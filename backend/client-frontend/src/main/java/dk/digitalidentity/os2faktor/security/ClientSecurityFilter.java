package dk.digitalidentity.os2faktor.security;

import java.io.IOException;

import dk.digitalidentity.os2faktor.controller.model.ErrorType;
import dk.digitalidentity.os2faktor.dao.ClientDao;
import dk.digitalidentity.os2faktor.dao.model.Client;
import dk.digitalidentity.os2faktor.service.HashingService;
import jakarta.servlet.Filter;
import jakarta.servlet.FilterChain;
import jakarta.servlet.FilterConfig;
import jakarta.servlet.ServletException;
import jakarta.servlet.ServletRequest;
import jakarta.servlet.ServletResponse;
import jakarta.servlet.http.HttpServletRequest;

public class ClientSecurityFilter implements Filter {
	public static final String SESSION_ERROR = "SESSION_ERROR";
	public static final String SESSION_CLIENT = "SESSION_CLIENT";
	public static final String SESSION_USER = "SESSION_USER";
	public static final String SESSION_SSN = "SESSION_SSN";
	public static final String SESSION_ROLE = "SESSION_ROLE";
	public static final String SESSION_DEVICE_ID = "SESSION_DEVICE_ID";
	public static final String SESSION_TYPE = "SESSION_TYPE";
	public static final String SESSION_API_KEY = "SESSION_API_KEY";
	public static final String SESSION_TOKEN = "SESSION_TOKEN";
	public static final String SESSION_TEST_LOGIN = "SESSION_TEST_LOGIN";
	public static final String SESSION_REDIRECTURL = "SESSION_REDIRECT_URL";
	public static final String SESSION_REDIRECTURL_TTS = "SESSION_REDIRECT_URL_TTS";
	public static final String SESSION_CVR = "SESSION_CVR";
	public static final String SESSION_NSIS_LEVEL = "SESSION_NSIS_LEVEL";

	private ClientDao clientDao;
	private HashingService hashingService;

	public void setClientDao(ClientDao clientDao) {
		this.clientDao = clientDao;
	}

	public void setHashingService(HashingService hashingService) {
		this.hashingService = hashingService;
	}

	@Override
	public void doFilter(ServletRequest servletRequest, ServletResponse servletResponse, FilterChain filterChain) throws IOException, ServletException {
		HttpServletRequest request = (HttpServletRequest) servletRequest;

		// if not authenticated, authenticate, otherwise just pass-through
		if (request.getSession().getAttribute(SESSION_CLIENT) == null) {
			String apiKey = request.getParameter("apiKey");
			String deviceId = request.getParameter("deviceId");

			if (apiKey != null && deviceId != null) {
				Client client = clientDao.findByDeviceId(deviceId);

				if (client == null) {
					request.getSession().setAttribute(SESSION_ERROR, ErrorType.UNKNOWN_CLIENT);
					request.getSession().removeAttribute(SESSION_CLIENT);
				}
				else {
					try {
						if (!hashingService.matches(apiKey, client.getApiKey())) {
							request.getSession().setAttribute(SESSION_ERROR, ErrorType.BAD_CREDENTIALS);
							request.getSession().removeAttribute(SESSION_CLIENT);
						}
						else {
							// force load everything (hibernate proxy hack)
							if (client.getUser() != null && client.getUser().getClients() != null) {
								client.getUser().getClients().size();
							}

							request.getSession().setAttribute(SESSION_CLIENT, client);
						}
					} catch (Exception ex) {
						request.getSession().setAttribute(SESSION_ERROR, ErrorType.EXCEPTION);
						request.getSession().removeAttribute(SESSION_CLIENT);
					}
				}
			}
			else {
				request.getSession().setAttribute(SESSION_ERROR, ErrorType.UNKNOWN_CLIENT);
				request.getSession().removeAttribute(SESSION_CLIENT);
			}
		}

		filterChain.doFilter(servletRequest, servletResponse);
	}

	@Override
	public void destroy() {
		;
	}

	@Override
	public void init(FilterConfig filterConfig) throws ServletException {
		;
	}
}
