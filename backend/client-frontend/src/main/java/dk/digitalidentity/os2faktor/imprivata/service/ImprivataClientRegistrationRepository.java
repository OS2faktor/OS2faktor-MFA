package dk.digitalidentity.os2faktor.imprivata.service;

import java.util.Map;
import java.util.Objects;
import java.util.concurrent.ConcurrentHashMap;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.security.oauth2.client.registration.ClientRegistration;
import org.springframework.security.oauth2.client.registration.ClientRegistrationRepository;
import org.springframework.security.oauth2.client.registration.ClientRegistrations;
import org.springframework.security.oauth2.core.ClientAuthenticationMethod;
import org.springframework.stereotype.Component;
import org.springframework.util.StringUtils;

import dk.digitalidentity.os2faktor.dao.MunicipalityDao;
import dk.digitalidentity.os2faktor.dao.model.Municipality;
import lombok.extern.slf4j.Slf4j;

// each municipality has its own Imprivata installation, so the OIDC client registrations are read from the database instead of application.properties.
// the registrationId is the CVR of the municipality
@Slf4j
@Component
public class ImprivataClientRegistrationRepository implements ClientRegistrationRepository {
	private final Map<String, CachedRegistration> cache = new ConcurrentHashMap<>();

	@Autowired
	private MunicipalityDao municipalityDao;

	@Value("${os2faktor.imprivata.scope}")
	private String[] scope;

	// the same redirect-uri is used for all municipalities, as Spring reads the registrationId from the stored authorization request on the callback
	@Value("${os2faktor.imprivata.redirectUri}")
	private String redirectUri;

	@Override
	public ClientRegistration findByRegistrationId(String registrationId) {
		Municipality municipality = municipalityDao.findByCvr(registrationId);
		if (!isConfigured(municipality)) {
			return null;
		}

		CachedRegistration cached = cache.get(registrationId);
		if (cached != null && cached.matches(municipality)) {
			return cached.clientRegistration();
		}

		try {
			// reads the endpoints from the discovery document of the issuer (network call, so the result is cached until the settings change)
			ClientRegistration clientRegistration = ClientRegistrations.fromIssuerLocation(municipality.getImprivataIssuerUri())
					.registrationId(registrationId)
					.clientName(municipality.getName())
					.clientId(municipality.getImprivataClientId())
					.clientSecret(municipality.getImprivataClientSecret())
					.clientAuthenticationMethod(ClientAuthenticationMethod.CLIENT_SECRET_POST)
					.scope(scope)
					.redirectUri(redirectUri)
					.build();

			cache.put(registrationId, new CachedRegistration(municipality.getImprivataIssuerUri(), municipality.getImprivataClientId(), municipality.getImprivataClientSecret(), clientRegistration));

			return clientRegistration;
		}
		catch (Exception ex) {
			log.error("Failed to load Imprivata OIDC configuration from issuer " + municipality.getImprivataIssuerUri() + " for municipality with cvr: " + registrationId, ex);
			return null;
		}
	}

	public boolean isConfigured(Municipality municipality) {
		return municipality != null &&
				StringUtils.hasLength(municipality.getImprivataIssuerUri()) &&
				StringUtils.hasLength(municipality.getImprivataClientId()) &&
				StringUtils.hasLength(municipality.getImprivataClientSecret());
	}

	private record CachedRegistration(String issuerUri, String clientId, String clientSecret, ClientRegistration clientRegistration) {
		boolean matches(Municipality municipality) {
			return Objects.equals(issuerUri, municipality.getImprivataIssuerUri()) &&
					Objects.equals(clientId, municipality.getImprivataClientId()) &&
					Objects.equals(clientSecret, municipality.getImprivataClientSecret());
		}
	}
}
