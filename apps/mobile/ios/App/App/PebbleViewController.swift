import UIKit
import Capacitor

class PebbleViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(PebbleNativePlugin())
    }
}
