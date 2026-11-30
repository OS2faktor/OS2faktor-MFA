package dk.digitalidentity.os2faktor.imprivata.service;

import java.util.Date;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

import dk.digitalidentity.os2faktor.dao.model.Client;
import dk.digitalidentity.os2faktor.dao.model.LocalClient;
import dk.digitalidentity.os2faktor.dao.model.User;
import dk.digitalidentity.os2faktor.dao.model.enums.ClientType;
import dk.digitalidentity.os2faktor.dao.model.enums.NSISLevel;
import dk.digitalidentity.os2faktor.service.ClientService;
import dk.digitalidentity.os2faktor.service.HashingService;
import dk.digitalidentity.os2faktor.service.IdGenerator;
import dk.digitalidentity.os2faktor.service.LocalClientService;

@Service
public class ImprivataRegistrationService {
	public static final String CLIENT_NAME = "Imprivata";

	@Autowired
	private ClientService clientService;

	@Autowired
	private LocalClientService localClientService;

	@Autowired
	private IdGenerator idGenerator;

	@Autowired
	private HashingService hashingService;

	public boolean isAlreadyRegistered(String imprivataId) {
		return !clientService.getActiveByImprivataId(imprivataId).isEmpty();
	}

	@Transactional(rollbackFor = Exception.class)
	public Client register(User user, String cvr, String imprivataId, String nsisLevel) throws Exception {
		Client client = new Client();
		client.setUseCount(0);
		client.setDeviceId(idGenerator.generateDeviceId());
		client.setApiKey(hashingService.encryptAndEncodeString(idGenerator.generateUuid()));
		client.setName(CLIENT_NAME);
		client.setType(ClientType.IMPRIVATA);
		client.setImprivataId(imprivataId);
		client.setNsisLevel(NSISLevel.valueOf(nsisLevel));

		// for hand-offs (cvr != null), we do not make a permanent link to the user - this is local-cvr only
		client.setUser(!StringUtils.hasLength(cvr) ? user : null);
		if (client.getUser() != null) {
			client.setAssociatedUserTimestamp(new Date());
		}

		client = clientService.save(client);

		// store a localClient if this is an external login, which links to the actual user
		if (StringUtils.hasLength(cvr)) {
			LocalClient localClient = new LocalClient();
			localClient.setAdminUserName("OS2faktor Login");
			localClient.setAdminUserUuid("OS2faktor Login");
			localClient.setCvr(cvr);
			localClient.setDeviceId(client.getDeviceId());
			localClient.setNsisLevel(nsisLevel);
			localClient.setSsn(user.getSsn());
			localClient.setTs(new Date());

			localClientService.save(localClient);
		}

		return client;
	}
}
