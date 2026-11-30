package dk.digitalidentity.os2faktor.imprivata.controller;

import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.Date;
import java.util.List;
import java.util.Objects;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.oauth2.client.authentication.OAuth2AuthenticationToken;
import org.springframework.security.oauth2.core.oidc.user.OidcUser;
import org.springframework.stereotype.Controller;
import org.springframework.ui.Model;
import org.springframework.util.StringUtils;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.util.UriComponentsBuilder;

import dk.digitalidentity.os2faktor.config.ImprivataSecurityConfiguration;
import dk.digitalidentity.os2faktor.dao.MunicipalityDao;
import dk.digitalidentity.os2faktor.dao.model.Client;
import dk.digitalidentity.os2faktor.dao.model.ExternalLoginSession;
import dk.digitalidentity.os2faktor.dao.model.Municipality;
import dk.digitalidentity.os2faktor.dao.model.User;
import dk.digitalidentity.os2faktor.imprivata.service.ImprivataClientRegistrationRepository;
import dk.digitalidentity.os2faktor.imprivata.service.ImprivataRegistrationService;
import dk.digitalidentity.os2faktor.imprivata.util.CprValidator;
import dk.digitalidentity.os2faktor.security.ClientSecurityFilter;
import dk.digitalidentity.os2faktor.service.ExternalLoginSessionService;
import dk.digitalidentity.os2faktor.service.SsnService;
import dk.digitalidentity.os2faktor.service.UserService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.servlet.http.HttpSession;
import lombok.extern.slf4j.Slf4j;

@Slf4j
@Controller
public class ImprivataRegistrationController {
	private static final String SESSION_USER_ID = "SESSION_IMPRIVATA_USER_ID";
	private static final String SESSION_CVR = "SESSION_IMPRIVATA_CVR";
	private static final String SESSION_REDIRECTURL = "SESSION_IMPRIVATA_REDIRECT_URL";
	private static final String SESSION_REDIRECTURL_TTS = "SESSION_IMPRIVATA_REDIRECT_URL_TTS";
	private static final int SESSION_MAX_AGE_MINUTES = 10;

	@Autowired
	private ExternalLoginSessionService externalLoginSessionService;

	@Autowired
	private ImprivataRegistrationService imprivataRegistrationService;

	@Autowired
	private UserService userService;

	@Autowired
	private SsnService ssnService;

	@Autowired
	private MunicipalityDao municipalityDao;

	@Autowired
	private ImprivataClientRegistrationRepository clientRegistrationRepository;

	@Value("${os2faktor.imprivata.claims.cpr}")
	private String cprClaim;

	@Value("${os2faktor.imprivata.claims.imprivataId}")
	private String imprivataIdClaim;

	@Value("${os2faktor.imprivata.claims.authenticationMethod}")
	private String imprivataAuthenticationMethodClaim;

	@Value("${os2faktor.imprivata.claims.authenticationMethodsAllowed}")
	private List<String> imprivataAllowedAuthenticationMethods;

	@GetMapping("/external/imprivataHandoff/{sessionKey}")
	public String imprivataHandoff(Model model, @PathVariable String sessionKey, @RequestParam(required = true) String redirect, HttpServletRequest request) throws Exception {
		// only https redirects are allowed, as the user is sent back to OS2faktor Login when the registration completes
		if (!redirect.startsWith("https://")) {
			log.warn("Supplied redirect is not https for sessionKey " + sessionKey + ": " + redirect);
			return error(model, "Ugyldigt link til registrering af Imprivata. Start registreringen forfra.", null);
		}

		ExternalLoginSession externalLoginSession = externalLoginSessionService.findBySessionKey(sessionKey);
		if (externalLoginSession == null) {
			log.warn("Supplied sessionKey did not exist: " + sessionKey);
			return error(model, "Ugyldigt link til registrering af Imprivata. Start registreringen forfra.", null);
		}

		if (externalLoginSession.getTts() == null || new Date().after(externalLoginSession.getTts())) {
			log.warn("Session for supplied sessionKey has expired: " + sessionKey);
			return error(model, "Linket til registrering af Imprivata er udløbet. Start registreringen forfra.", redirect);
		}

		// the registration happens at the Imprivata installation of the municipality that started the hand-off
		String cvr = externalLoginSession.getLoginServiceProvider().getCvr();
		Municipality municipality = municipalityDao.findByCvr(cvr);
		if (!clientRegistrationRepository.isConfigured(municipality)) {
			log.warn("Imprivata registration attempted for municipality that has not configured Imprivata (cvr: " + cvr + ")");
			return error(model, "Imprivata er ikke sat op for din organisation.", redirect);
		}

		User user = userService.getOrGenerateUser(externalLoginSession);

		// start from a fresh session, so a previous Imprivata login in this application is never reused for a new registration
		HttpSession oldSession = request.getSession(false);
		if (oldSession != null) {
			oldSession.invalidate();
		}

		HttpSession session = request.getSession();
		session.setAttribute(ImprivataSecurityConfiguration.SESSION_REGISTRATION_ID, cvr);
		session.setAttribute(ClientSecurityFilter.SESSION_NSIS_LEVEL, externalLoginSession.getNsisLevel().toString());
		session.setAttribute(SESSION_USER_ID, user.getId());
		session.setAttribute(SESSION_CVR, cvr);
		session.setAttribute(SESSION_REDIRECTURL, redirect);
		session.setAttribute(SESSION_REDIRECTURL_TTS, LocalDateTime.now(ZoneOffset.UTC));

		// go to /imprivMitID which is just a trigger for MitID before we forward to the final endpoint
		return "redirect:/imprivMitID";
	}

	@GetMapping("/imprivMitID")
	public String triggerMitID(Model model, HttpServletRequest request, HttpServletResponse response) {
		// to get here, the user is not authenticated with MitID - we extract the relevant information,
		// clear the session, and then store what we need for Imprivata registration

		HttpSession session = request.getSession(false);
		if (session != null) {
			// extract existing value
			User user = (User) session.getAttribute(ClientSecurityFilter.SESSION_USER);

			if (user == null || !StringUtils.hasText(user.getSsn())) {
				log.warn("User hit /imprivMitID but without a cpr on session");
				return error(model, "Intet personnummer fundet i MitID session - registrering af Imprivata ikke mulig", null);				
			}

			// grab imprivata session information
			long userId = (Long) session.getAttribute(SESSION_USER_ID);
			String cvr = (String) session.getAttribute(SESSION_CVR);
			String nsisLevel = (String) session.getAttribute(ClientSecurityFilter.SESSION_NSIS_LEVEL);
			String redirectUrl = (String) session.getAttribute(SESSION_REDIRECTURL);
			LocalDateTime redirectUrlTts = (LocalDateTime) session.getAttribute(SESSION_REDIRECTURL_TTS);

			// clear session
			SecurityContextHolder.clearContext();
			session.invalidate();
			
			// create new session and store values
			session = request.getSession(true);
			session.setAttribute(ClientSecurityFilter.SESSION_NSIS_LEVEL, nsisLevel);
			session.setAttribute(ClientSecurityFilter.SESSION_SSN, user.getSsn());
			session.setAttribute(ImprivataSecurityConfiguration.SESSION_REGISTRATION_ID, cvr);
			session.setAttribute(SESSION_USER_ID, userId);
			session.setAttribute(SESSION_CVR, cvr);
			session.setAttribute(SESSION_REDIRECTURL, redirectUrl);
			session.setAttribute(SESSION_REDIRECTURL_TTS, redirectUrlTts);
		}
		else {
			log.warn("User hit /imprivMitID without being authenticated - should not happen");
			return error(model, "Ingen gennemført MitID session tilgængelig - registrering af Imprivata ikke mulig", null);
		}

		// now trigger Imprivata (OIDC) login
		return "redirect:/imprivata/registration";
	}

	@GetMapping("/imprivata/registration")
	public String registration(Model model, @AuthenticationPrincipal OidcUser oidcUser, OAuth2AuthenticationToken authentication, HttpServletRequest request) throws Exception {
		HttpSession session = request.getSession();
		String registrationId = (String) session.getAttribute(ImprivataSecurityConfiguration.SESSION_REGISTRATION_ID);
		Long userId = (Long) session.getAttribute(SESSION_USER_ID);
		String cvr = (String) session.getAttribute(SESSION_CVR);
		String redirect = (String) session.getAttribute(SESSION_REDIRECTURL);
		LocalDateTime redirectTts = (LocalDateTime) session.getAttribute(SESSION_REDIRECTURL_TTS);
		String mitIdSsn = (String) session.getAttribute(ClientSecurityFilter.SESSION_SSN);
		String nsisLevel = (String) session.getAttribute(ClientSecurityFilter.SESSION_NSIS_LEVEL);

		// the session is not needed after this point, and invalidating it forces a new Imprivata login on the next registration
		SecurityContextHolder.clearContext();
		session.invalidate();

		if (userId == null || redirect == null || redirectTts == null) {
			log.warn("Registration attempted without a hand-off from OS2faktor Login");
			return error(model, "Registreringen af Imprivata skal startes fra OS2faktor Login.", null);
		}
		
		if (mitIdSsn == null) {
			log.warn("Registration attempted without a cpr from MitID");
			return error(model, "Registreringen af Imprivata kan først foretages efter et login med MitID", null);			
		}

		// the user must have logged in at the Imprivata of the municipality that started the hand-off
		if (!Objects.equals(registrationId, authentication.getAuthorizedClientRegistrationId())) {
			log.warn("Imprivata login was performed at " + authentication.getAuthorizedClientRegistrationId() + " but the hand-off was for cvr: " + cvr);
			return error(model, "Registreringen af Imprivata skal startes fra OS2faktor Login.", redirect);
		}

		User user = userService.getById(userId);
		if (user == null) {
			log.warn("User with id " + userId + " from the hand-off no longer exists (cvr: " + cvr + ")");
			return error(model, "Registreringen af Imprivata skal startes fra OS2faktor Login.", redirect);
		}

		if (redirectTts.plusMinutes(SESSION_MAX_AGE_MINUTES).isBefore(LocalDateTime.now(ZoneOffset.UTC))) {
			log.warn("Registration session expired for user with pid: " + user.getPid() + " (cvr: " + cvr + ")");
			return error(model, "Registreringen af Imprivata er udløbet. Start registreringen forfra.", redirect);
		}

		String cpr = oidcUser.getClaimAsString(cprClaim);
		String amr = oidcUser.getClaimAsString(imprivataAuthenticationMethodClaim);
		String imprivataId = oidcUser.getClaimAsString(imprivataIdClaim);

		if (!CprValidator.isValid(cpr)) {
			log.warn("Invalid CPR in claim '" + cprClaim + "' from Imprivata user " + oidcUser.getSubject() + " for user with pid: " + user.getPid() + " (cvr: " + cvr + ")");
			return error(model, "Imprivata returnerede ikke et gyldigt CPR-nummer.", redirect);
		}
		
		if (!StringUtils.hasText(amr)) {
			log.warn("Missing authentication claim '" + imprivataAuthenticationMethodClaim + "' from Imprivata user " + oidcUser.getSubject() + " for user with pid: " + user.getPid() + " (cvr: " + cvr + ")");
			return error(model, "Imprivata returnerede ikke et amr claim", redirect);
		}

		if (!imprivataAllowedAuthenticationMethods.contains(amr)) {
			log.warn("Invalid authentication claim '" + amr + "' from Imprivata user " + oidcUser.getSubject() + " for user with pid: " + user.getPid() + " (cvr: " + cvr + ")");
			return error(model, "Imprivata returnerede ikke et gyldigt amr claim (" + amr + ")", redirect);
		}

		if (!Objects.equals(ssnService.encryptAndEncodeSsn(cpr), user.getSsn())) {
			log.warn("CPR from Imprivata user " + oidcUser.getSubject() + " does not match the CPR of user with pid: " + user.getPid() + " (cvr: " + cvr + ")");
			return error(model, "Personnummeret fra Imprivata matcher ikke det personnummer du er registreret i OS2faktor med", redirect);
		}

		if (!Objects.equals(ssnService.encryptAndEncodeSsn(cpr), mitIdSsn)) {
			log.warn("CPR from Imprivata user " + oidcUser.getSubject() + " does not match the CPR of stored MitID CPR");
			return error(model, "Personnummeret fra Imprivata matcher ikke det personnummer der kom fra MitID.", redirect);
		}

		if (!StringUtils.hasLength(imprivataId)) {
			log.warn("Invalid Imprivata ID in claim '" + imprivataIdClaim + "' from Imprivata user " + oidcUser.getSubject() + " for user with pid: " + user.getPid() + " (cvr: " + cvr + ")");
			return error(model, "Imprivata returnerede ikke et gyldigt Imprivata ID.", redirect);
		}

		// the Imprivata ID is used to lookup the client on login, so it must be unique among active clients
		if (imprivataRegistrationService.isAlreadyRegistered(imprivataId)) {
			log.warn("Imprivata ID " + imprivataId + " is already registered on another client. Attempted by user with pid: " + user.getPid() + " (cvr: " + cvr + ")");
			return error(model, "Denne Imprivata konto er allerede registreret.", redirect);
		}

		Client client = imprivataRegistrationService.register(user, cvr, imprivataId, nsisLevel);
		log.info("Registered Imprivata client " + client.getDeviceId() + " with Imprivata ID " + imprivataId + " for user with pid: " + user.getPid() + " (cvr: " + cvr + ")");

		return "redirect:" + UriComponentsBuilder.fromUriString(redirect)
				.queryParam("result", true)
				.queryParam("deviceId", client.getDeviceId())
				.queryParam("name", client.getName())
				.encode()
				.toUriString();
	}

	private String error(Model model, String message, String redirect) {
		model.addAttribute("title", "Registrering af Imprivata fejlede");
		model.addAttribute("message", message);
		model.addAttribute("redirect", redirect);
		model.addAttribute("success", false);

		return "imprivata/message";
	}
}
