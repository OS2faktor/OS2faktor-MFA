package dk.digitalidentity.returntocaller;

import org.apache.cordova.CallbackContext;
import org.apache.cordova.CordovaPlugin;
import org.json.JSONArray;

public class ReturnToCallerPlugin extends CordovaPlugin {

    @Override
    public boolean execute(String action, JSONArray args, CallbackContext callbackContext) {
        if (!"moveToBack".equals(action)) {
            return false;
        }

        cordova.getActivity().runOnUiThread(() -> {
            // Opens nothing and passes no data: Android brings forward whichever task was in front
            // before this one, e.g. the browser or app that started the login.
            boolean moved = cordova.getActivity().moveTaskToBack(true);
            callbackContext.success(moved ? 1 : 0);
        });

        return true;
    }
}
