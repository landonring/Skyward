import SwiftUI
import WidgetKit

@main
struct SkywardWidgetBundle: WidgetBundle {
    var body: some Widget {
        OverheadWidget()
        FlightWidget()
        ATCWidget()
        ATCLiveActivityWidget()
        FlightLiveActivityWidget()
    }
}
