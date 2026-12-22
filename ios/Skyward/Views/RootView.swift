import SwiftUI

/// `skyward://atc/KJFK` — from the Live Activity's tap target.
private struct ATCDeepLink: Identifiable {
    let ident: String

    var id: String { ident }

    init?(url: URL) {
        guard url.scheme?.lowercased() == "skyward",
              url.host?.lowercased() == "atc",
              let raw = url.pathComponents.dropFirst().first
        else { return nil }
        let ident = raw.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        guard !ident.isEmpty else { return nil }
        self.ident = ident
    }
}

struct RootView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.scenePhase) private var scenePhase
    @State private var atcLink: ATCDeepLink?

    var body: some View {
        Group {
            if model.didOnboard {
                tabs
                    .transition(.opacity)
            } else {
                OnboardingView {
                    model.didOnboard = true
                }
                .transition(.opacity)
            }
        }
        .animation(.easeInOut(duration: 0.3), value: model.didOnboard)
        .onAppear {
            configureBars()
            model.start()
        }
        .onChange(of: scenePhase) { _, phase in
            switch phase {
            case .active:
                model.start()
            case .background:
                model.stop()
                // WidgetKit does not redraw a Home Screen widget while its app
                // is open, so leaving the foreground is the moment that
                // instance has to be given a current timeline.
                WidgetBridge.refreshAll()
            default:
                break
            }
        }
        // The widgets and Dynamic Island open onto the thing they show: the
        // tracked flight, the ATC feed, or the airport list to pick one.
        .onOpenURL { url in
            switch url.host?.lowercased() {
            case "flight":
                model.tab = .flight
                return
            case "airports":
                model.tab = .airports
                return
            default:
                break
            }

            guard let link = ATCDeepLink(url: url) else { return }
            let player = ATCPlayer.shared
            if !player.isActive(at: link.ident),
               let airport = ATCFeedCatalog.shared.airport(for: link.ident),
               let feed = airport.feeds.first {
                player.play(feed: feed, airport: airport)
            }
            atcLink = link
        }
        .fullScreenCover(item: $atcLink) { link in
            ATCPlayerView(ident: link.ident)
        }
    }

    private var tabs: some View {
        TabView(selection: $model.tab) {
            NavigationStack {
                RadarView()
            }
            .tabItem {
                Label("Radar", systemImage: "dot.radiowaves.left.and.right")
            }
            .tag(AppModel.Tab.radar)

            NavigationStack {
                MyFlightView()
            }
            .tabItem {
                Label("My Flight", systemImage: "airplane.departure")
            }
            .tag(AppModel.Tab.flight)

            NavigationStack {
                AirportsView()
            }
            .tabItem {
                Label("Airports", systemImage: "mappin.and.ellipse")
            }
            .tag(AppModel.Tab.airports)

            NavigationStack {
                SettingsView()
            }
            .tabItem {
                Label("Settings", systemImage: "gearshape")
            }
            .tag(AppModel.Tab.settings)
        }
        .tint(Theme.amber)
    }

    private func configureBars() {
        let tabAppearance = UITabBarAppearance()
        tabAppearance.configureWithOpaqueBackground()
        tabAppearance.backgroundColor = UIColor(Theme.bg)
        tabAppearance.shadowColor = UIColor(Theme.line)
        tabAppearance.stackedLayoutAppearance.normal.iconColor = UIColor(Theme.faint)
        tabAppearance.stackedLayoutAppearance.normal.titleTextAttributes = [.foregroundColor: UIColor(Theme.faint)]
        tabAppearance.stackedLayoutAppearance.selected.iconColor = UIColor(Theme.amber)
        tabAppearance.stackedLayoutAppearance.selected.titleTextAttributes = [.foregroundColor: UIColor(Theme.amber)]
        UITabBar.appearance().standardAppearance = tabAppearance
        UITabBar.appearance().scrollEdgeAppearance = tabAppearance

        let navAppearance = UINavigationBarAppearance()
        navAppearance.configureWithOpaqueBackground()
        navAppearance.backgroundColor = UIColor(Theme.bg)
        navAppearance.shadowColor = UIColor(Theme.line)
        navAppearance.titleTextAttributes = [
            .foregroundColor: UIColor(Theme.ink),
            .font: UIFont.systemFont(ofSize: 17, weight: .bold),
        ]
        navAppearance.largeTitleTextAttributes = [
            .foregroundColor: UIColor(Theme.ink),
            .font: UIFont.systemFont(ofSize: 34, weight: .heavy),
        ]
        UINavigationBar.appearance().standardAppearance = navAppearance
        UINavigationBar.appearance().scrollEdgeAppearance = navAppearance
        UINavigationBar.appearance().compactAppearance = navAppearance
    }
}
