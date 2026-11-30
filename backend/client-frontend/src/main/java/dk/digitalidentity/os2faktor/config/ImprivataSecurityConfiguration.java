package dk.digitalidentity.os2faktor.config;

import java.nio.charset.StandardCharsets;

import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.annotation.Order;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.oauth2.client.web.DefaultOAuth2AuthorizationRequestResolver;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.web.util.UriUtils;

import dk.digitalidentity.os2faktor.imprivata.service.ImprivataClientRegistrationRepository;
import jakarta.servlet.http.HttpSession;

// the Imprivata (OIDC) login is kept in its own filter chain for /imprivata/**, so it is separated from the SAML filter chain that handles everything else
@Configuration
public class ImprivataSecurityConfiguration {

	// the registrationId (CVR) of the municipality whose Imprivata the user must login at - set by the hand-offs before the login starts
	public static final String SESSION_REGISTRATION_ID = "SESSION_IMPRIVATA_REGISTRATION_ID";

	private static final String AUTHORIZATION_BASE_URI = "/imprivata/oauth2/authorization";

	@Bean
	@Order(1)
	public SecurityFilterChain imprivataSecurityFilterChain(HttpSecurity http, ImprivataClientRegistrationRepository clientRegistrationRepository) throws Exception {
		// always force a new login at Imprivata, so an existing Imprivata session is never reused for a registration or an MFA login
		DefaultOAuth2AuthorizationRequestResolver authorizationRequestResolver = new DefaultOAuth2AuthorizationRequestResolver(clientRegistrationRepository, AUTHORIZATION_BASE_URI);
		authorizationRequestResolver.setAuthorizationRequestCustomizer(customizer -> customizer.additionalParameters(params -> params.put("prompt", "login")));

		http
			.securityMatcher("/imprivata/**")
			.authorizeHttpRequests(auth -> auth
				// the hand-offs (/external/imprivataHandoff and /mfalogin/imprivata) are outside this chain, everything in here requires an Imprivata login
				.requestMatchers("/imprivata/missingHandoff", "/imprivata/loginFailed").permitAll()
				.anyRequest().authenticated())
			.oauth2Login(oauth2 -> oauth2
				.clientRegistrationRepository(clientRegistrationRepository)
				.authorizationEndpoint(endpoint -> endpoint.authorizationRequestResolver(authorizationRequestResolver))
				.loginProcessingUrl("/imprivata/login/oauth2/code/*")
				.failureUrl("/imprivata/loginFailed"))
			// send the user to the Imprivata of the municipality chosen by the hand-off, the original request is restored after the login
			.exceptionHandling(exceptionHandling -> exceptionHandling
				.authenticationEntryPoint((request, response, _) -> {
					HttpSession session = request.getSession(false);
					String registrationId = (session != null) ? (String) session.getAttribute(SESSION_REGISTRATION_ID) : null;

					if (registrationId == null) {
						response.sendRedirect(request.getContextPath() + "/imprivata/missingHandoff");
					}
					else {
						response.sendRedirect(request.getContextPath() + AUTHORIZATION_BASE_URI + "/" + UriUtils.encodePathSegment(registrationId, StandardCharsets.UTF_8));
					}
				}));

		return http.build();
	}
}
