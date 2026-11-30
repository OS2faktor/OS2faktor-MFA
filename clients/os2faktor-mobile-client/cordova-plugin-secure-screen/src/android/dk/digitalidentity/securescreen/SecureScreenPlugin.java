package dk.digitalidentity.securescreen;

import android.view.WindowManager;

import org.apache.cordova.CallbackContext;
import org.apache.cordova.CordovaPlugin;
import org.json.JSONArray;

public class SecureScreenPlugin extends CordovaPlugin {

    @Override
    public boolean execute(String action, JSONArray args, CallbackContext callbackContext) {
        if (!"enable".equals(action) && !"disable".equals(action)) {
            return false;
        }

        final boolean enable = "enable".equals(action);
        cordova.getActivity().runOnUiThread(() -> {
            if (enable) {
                cordova.getActivity().getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
            }
            else {
                cordova.getActivity().getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
            }

            callbackContext.success();
        });

        return true;
    }
}
