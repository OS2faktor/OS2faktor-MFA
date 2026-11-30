package dk.digitalidentity.os2faktor.imprivata.util;

import java.time.DateTimeException;
import java.time.LocalDate;

public class CprValidator {

	// checks that the CPR consists of 10 digits (optionally with a dash after the birthdate), and that the first 6 digits
	// form a valid date. Modulus 11 is not checked, as CPR numbers without modulus 11 have been issued since 2007
	public static boolean isValid(String cpr) {
		if (cpr == null) {
			return false;
		}

		if (cpr.length() == 11 && cpr.charAt(6) == '-') {
			cpr = cpr.substring(0, 6) + cpr.substring(7);
		}

		if (!cpr.matches("\\d{10}")) {
			return false;
		}

		int day = Integer.parseInt(cpr.substring(0, 2));
		int month = Integer.parseInt(cpr.substring(2, 4));
		int year = Integer.parseInt(cpr.substring(4, 6));
		int centuryDigit = cpr.charAt(6) - '0';

		// century is determined by the 7th digit (and the 2-digit year), as defined by the CPR office
		if (centuryDigit <= 3) {
			year += 1900;
		}
		else if (centuryDigit == 4 || centuryDigit == 9) {
			year += (year <= 36) ? 2000 : 1900;
		}
		else {
			year += (year <= 57) ? 2000 : 1800;
		}

		try {
			LocalDate.of(year, month, day);
		}
		catch (DateTimeException ex) {
			return false;
		}

		return true;
	}
}
