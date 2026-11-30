package dk.digitalidentity.os2faktor.imprivata.controller;

import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.Date;
import java.util.Objects;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.client.authentication.OAuth2AuthenticationToken;
import org.springframework.security.oauth2.core.oidc.user.OidcUser;
import org.springframework.stereotype.Controller;
import org.springframework.ui.Model;
import org.springframework.util.StringUtils;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestParam;

import dk.digitalidentity.os2faktor.config.ImprivataSecurityConfiguration;
import dk.digitalidentity.os2faktor.dao.NotificationDao;
import dk.digitalidentity.os2faktor.dao.ServerDao;
import dk.digitalidentity.os2faktor.dao.model.Client;
import dk.digitalidentity.os2faktor.dao.model.Municipality;
import dk.digitalidentity.os2faktor.dao.model.Notification;
import dk.digitalidentity.os2faktor.dao.model.Server;
import dk.digitalidentity.os2faktor.dao.model.enums.ClientType;
import dk.digitalidentity.os2faktor.imprivata.service.ImprivataClientRegistrationRepository;
import dk.digitalidentity.os2faktor.service.ClientService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpSession;
import lombok.extern.slf4j.Slf4j;

@Slf4j
@Controller
public class ImprivataLoginController {
	private static final String SESSION_POLLINGKEY = "SESSION_IMPRIVATA_LOGIN_POLLING_KEY";
	private static final String SESSION_REDIRECTURL = "SESSION_IMPRIVATA_LOGIN_REDIRECT_URL";
	private static final String SESSION_REDIRECTURL_TTS = "SESSION_IMPRIVATA_LOGIN_REDIRECT_URL_TTS";
	private static final int SESSION_MAX_AGE_MINUTES = 10;

	@Autowired
	private NotificationDao notificationDao;

	@Autowired
	private ClientService clientService;

	@Autowired
	private ServerDao serverDao;

	@Autowired
	private ImprivataClientRegistrationRepository clientRegistrationRepository;

	@Value("${os2faktor.imprivata.claims.imprivataId}")
	private String imprivataIdClaim;

	// called by the IdP (redirectUrl on the notification), protected by the pollingKey issued by the backend
	@GetMapping("/mfalogin/imprivata/{pollingKey}")
	public String initLogin(Model model, @PathVariable String pollingKey, @RequestParam(required = false, defaultValue = "") String redirectUrl, HttpServletRequest request) {
		Notification notification = notificationDao.findByPollingKey(pollingKey);
		String error = validate(notification, pollingKey);
		if (error != null) {
			return error(model, error, null);
		}

		// only https redirects are allowed, anything else falls back to the "you can close this window" page
		if (StringUtils.hasLength(redirectUrl) && !redirectUrl.startsWith("https://")) {
			log.warn("Ignoring non-https redirectUrl for pollingKey " + pollingKey + ": " + redirectUrl);
			redirectUrl = null;
		}

		// the login happens at the Imprivata installation of the municipality that owns the server requesting the MFA login
		Server server = serverDao.findById(notification.getServerId()).orElse(null);
		Municipality municipality = (server != null) ? server.getMunicipality() : null;
		if (!clientRegistrationRepository.isConfigured(municipality)) {
			log.warn("Imprivata MFA login attempted from server " + notification.getServerId() + " whose municipality has not configured Imprivata (cvr: " + (municipality != null ? municipality.getCvr() : null) + ")");
			return error(model, "Imprivata er ikke sat op for din organisation.", redirectUrl);
		}

		// start from a fresh session, so a previous Imprivata login in this application is never reused for a new MFA login
		HttpSession oldSession = request.getSession(false);
		if (oldSession != null) {
			oldSession.invalidate();
		}

		HttpSession session = request.getSession();
		session.setAttribute(ImprivataSecurityConfiguration.SESSION_REGISTRATION_ID, municipality.getCvr());
		session.setAttribute(SESSION_POLLINGKEY, pollingKey);
		session.setAttribute(SESSION_REDIRECTURL, StringUtils.hasLength(redirectUrl) ? redirectUrl : null);
		session.setAttribute(SESSION_REDIRECTURL_TTS, LocalDateTime.now(ZoneOffset.UTC));

		// requires an Imprivata (OIDC) login, which happens before the controller is hit
		return "redirect:/imprivata/authentication";
	}

	@GetMapping("/imprivata/authentication")
	public String authentication(Model model, @AuthenticationPrincipal OidcUser oidcUser, OAuth2AuthenticationToken authentication, HttpServletRequest request) {
		HttpSession session = request.getSession();
		String registrationId = (String) session.getAttribute(ImprivataSecurityConfiguration.SESSION_REGISTRATION_ID);
		String pollingKey = (String) session.getAttribute(SESSION_POLLINGKEY);
		String redirectUrl = (String) session.getAttribute(SESSION_REDIRECTURL);
		LocalDateTime redirectTts = (LocalDateTime) session.getAttribute(SESSION_REDIRECTURL_TTS);

		// the session is not needed after this point, and invalidating it forces a new Imprivata login on the next MFA login
		session.invalidate();

		if (pollingKey == null || redirectTts == null) {
			log.warn("Imprivata MFA login attempted without a hand-off from OS2faktor Login by Imprivata user " + oidcUser.getSubject());
			return error(model, "Login med Imprivata skal startes fra OS2faktor Login.", null);
		}

		// the user must have logged in at the Imprivata of the municipality that owns the server requesting the MFA login
		if (!Objects.equals(registrationId, authentication.getAuthorizedClientRegistrationId())) {
			log.warn("Imprivata login was performed at " + authentication.getAuthorizedClientRegistrationId() + " but the MFA login for pollingKey " + pollingKey + " was for cvr: " + registrationId);
			return error(model, "Login med Imprivata skal startes fra OS2faktor Login.", redirectUrl);
		}

		if (redirectTts.plusMinutes(SESSION_MAX_AGE_MINUTES).isBefore(LocalDateTime.now(ZoneOffset.UTC))) {
			log.warn("Imprivata MFA login session expired for pollingKey " + pollingKey + " and Imprivata user " + oidcUser.getSubject());
			return error(model, "Login med Imprivata er udløbet. Start login forfra.", redirectUrl);
		}

		// lookup again, as the state might have changed while the user was logging in at Imprivata
		Notification notification = notificationDao.findByPollingKey(pollingKey);
		String error = validate(notification, pollingKey);
		if (error != null) {
			return error(model, error, redirectUrl);
		}

		Client client = notification.getClient();
		String imprivataId = oidcUser.getClaimAsString(imprivataIdClaim);

		// the Imprivata user must be the one that was registered on the client
		if (!StringUtils.hasLength(imprivataId) || !Objects.equals(imprivataId, client.getImprivataId())) {
			log.warn("Imprivata user " + imprivataId + " does not match Imprivata ID " + client.getImprivataId() + " on client " + client.getDeviceId() + " (server: " + notification.getServerName() + ", username: " + notification.getUsername() + ") - rejecting MFA login");

			notification.setClientRejected(true);
			notification.setClientResponseTimestamp(new Date());
			notificationDao.save(notification);

			return error(model, "Du loggede ind med en anden Imprivata konto end den der er registreret som 2-faktor enhed.", redirectUrl);
		}

		client.setUseCount(client.getUseCount() + 1);
		clientService.save(client);

		notification.setClientAuthenticated(true);
		notification.setClientResponseTimestamp(new Date());
		notificationDao.save(notification);

		log.info("Imprivata MFA login completed for client " + client.getDeviceId() + " with Imprivata ID " + imprivataId + " (server: " + notification.getServerName() + ", username: " + notification.getUsername() + ")");

		if (StringUtils.hasLength(redirectUrl)) {
			return "redirect:" + redirectUrl;
		}

		model.addAttribute("title", "Login med Imprivata gennemført");
		model.addAttribute("message", "Du kan nu lukke dette vindue og gå tilbage til det sted du var ved at logge ind.");
		model.addAttribute("success", true);

		return "imprivata/message";
	}

	// shown when an Imprivata login is attempted without first going through one of the hand-offs from OS2faktor Login
	@GetMapping("/imprivata/missingHandoff")
	public String missingHandoff(Model model) {
		model.addAttribute("title", "Imprivata");
		model.addAttribute("message", "Imprivata skal startes fra OS2faktor Login.");
		model.addAttribute("success", false);

		return "imprivata/message";
	}

	// shown when the login at Imprivata fails (e.g. the user cancels, or the tokens from Imprivata cannot be validated)
	@GetMapping("/imprivata/loginFailed")
	public String loginFailed(Model model) {
		model.addAttribute("title", "Login med Imprivata fejlede");
		model.addAttribute("message", "Login hos Imprivata fejlede. Start forfra fra OS2faktor Login.");
		model.addAttribute("success", false);

		return "imprivata/message";
	}

	// returns an error message for the user if the notification cannot be used for an Imprivata login, otherwise null
	private String validate(Notification notification, String pollingKey) {
		if (notification == null) {
			log.warn("Called Imprivata login with unknown pollingKey: " + pollingKey);
			return "Ugyldigt link til login med Imprivata. Start login forfra.";
		}

		Client client = notification.getClient();
		if (client == null || !ClientType.IMPRIVATA.equals(client.getType())) {
			log.warn("Called Imprivata login with non-Imprivata client: " + (client != null ? client.getDeviceId() : null) + " (server: " + notification.getServerName() + ")");
			return "Ugyldigt link til login med Imprivata. Start login forfra.";
		}

		if (client.isDisabled()) {
			log.warn("Disabled Imprivata client " + client.getDeviceId() + " tried to complete an MFA login (server: " + notification.getServerName() + ", username: " + notification.getUsername() + ")");
			return "Din Imprivata 2-faktor enhed er spærret.";
		}

		if (client.isLocked()) {
			log.warn("Locked Imprivata client " + client.getDeviceId() + " tried to complete an MFA login (server: " + notification.getServerName() + ", username: " + notification.getUsername() + ")");
			return "Din Imprivata 2-faktor enhed er midlertidigt låst.";
		}

		if (notification.isClientAuthenticated() || notification.isClientRejected()) {
			log.warn("Imprivata client " + client.getDeviceId() + " tried to complete an MFA login that was already completed (server: " + notification.getServerName() + ", username: " + notification.getUsername() + ")");
			return "Dette login er allerede afsluttet. Start login forfra.";
		}

		return null;
	}

	private String error(Model model, String message, String redirect) {
		model.addAttribute("title", "Login med Imprivata fejlede");
		model.addAttribute("message", message);
		model.addAttribute("redirect", redirect);
		model.addAttribute("success", false);

		return "imprivata/message";
	}
}
