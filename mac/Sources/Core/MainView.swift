// The window: five places in the sidebar, the tabs of a place in the toolbar, the page beside them.
import SwiftUI

/// Whether the service answers, for the pages.
@MainActor @Observable final class ServiceStatus {
    var state = ServiceState.starting
    /// macOS does not show the notifications of Nexus.
    var silenced = false
    @ObservationIgnored var restart: () -> Void = {}
}

struct MainView: View {
    let router: Router, status: ServiceStatus
    @AppStorage("theme") private var theme = "auto"
    @AppStorage("accent") private var accent = ""
    private let mail = Feeds.mail, version = Feeds.version, runtime = Feeds.runtime
    @Local private var narrow = false

    var body: some View {
        NavigationSplitView {
            List(selection: Binding(get: { router.route.place }, set: { if let place = $0, place != router.route.place { router.open(place) } })) {
                ForEach(Place.allCases) { place in Label(place.label, systemImage: place.symbol).badge(badge(place)).tag(place) }
            }
            .navigationSplitViewColumnWidth(min: 160, ideal: 190, max: 260)
        } detail: {
            page.frame(maxWidth: .infinity, maxHeight: .infinity)
                .safeAreaInset(edge: .top, spacing: 0) { VStack(spacing: 0) { notice; if narrow, hasTabs { tabs.padding(6).frame(maxWidth: .infinity).background(.bar); Divider() } } }
                .onGeometryChange(for: Bool.self) { $0.size.width < 860 } action: { narrow = $0 }
                .navigationTitle(router.route.place.label)
                .toolbar { toolbar }
        }
        .frame(minWidth: 800, minHeight: 520)
        .environment(router).environment(status)
        .following(mail).following(version).following(runtime)
        .preferredColorScheme(theme == "light" ? .light : theme == "dark" ? .dark : nil)
        .tint(Color(hex: accent))
        .environment(\.openURL, OpenURLAction { open($0) })
    }
    private func badge(_ place: Place) -> Int {
        switch place { case .messages: mail.value?.threads.reduce(0) { $0 + $1.unread } ?? 0; case .settings: version.value?.newer == true ? 1 : 0; default: 0 }
    }
    /// Links inside Nexus open here, all others in the browser.
    private func open(_ url: URL) -> OpenURLAction.Result {
        if url.scheme == nil || url.scheme == "nexus" { router.open(address: url.fragment ?? url.absoluteString.replacingOccurrences(of: "nexus://", with: "")); return .handled }
        return ["http", "https", "mailto"].contains(url.scheme?.lowercased()) ? .systemAction : .discarded
    }

    @ViewBuilder private var page: some View {
        let route = router.route
        switch route.place {
        case .activity: HomePages(tab: route.tab, arg: route.arg)
        case .messages: MessagesPage(peer: route.arg)
        case .work: WorkPages(tab: route.tab, arg: route.arg)
        case .agents: AgentsPages(tab: route.tab, arg: route.arg)
        case .settings: SettingsPages(tab: route.tab, arg: route.arg)
        }
    }
    @ViewBuilder private var notice: some View {
        switch status.state {
        case .running: EmptyView()
        case .starting: bar("Nexus is starting…", "hourglass")
        case .problem(let reason): HStack { bar(reason + ". Nexus keeps trying to start it.", "exclamationmark.triangle.fill"); Button("Start Now") { status.restart() }.padding(.trailing, 12) }.background(.bar)
        }
    }
    private func bar(_ text: String, _ symbol: String) -> some View {
        Label(text, systemImage: symbol).font(.callout).frame(maxWidth: .infinity).padding(8).background(.bar)
    }
    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        ToolbarItemGroup(placement: .navigation) {
            Button("Back", systemImage: "chevron.left") { router.back() }.disabled(!router.canGoBack)
            Button("Forward", systemImage: "chevron.right") { router.forward() }.disabled(!router.canGoForward)
        }
        if hasTabs, !narrow { ToolbarItem(placement: .principal) { tabs } } // a narrow toolbar would hide them in its overflow menu
    }
    private var hasTabs: Bool { !router.route.place.tabs.isEmpty }
    private var tabs: some View {
        Picker("Section", selection: Binding(get: { router.route.tab }, set: { router.open(router.route.place, $0) })) {
            ForEach(router.route.place.tabs, id: \.id) { Text($0.label + (marked($0.id) ? " •" : "")).accessibilityLabel($0.label + (marked($0.id) ? ", needs attention" : "")).tag($0.id) }
        }.pickerStyle(.segmented).labelsHidden().fixedSize()
    }
    /// A tab that has something to say while another one is open.
    private func marked(_ tab: String) -> Bool {
        switch tab { case "health": runtime.value?.checks.contains(where: \.unhealthy) == true; case "updates": version.value?.newer == true; default: false }
    }
}
extension Color {
    /// `#rrggbb`; nothing for any other text, which means the accent colour of the Mac.
    init?(hex: String) {
        guard hex.count == 7, hex.hasPrefix("#"), let value = UInt32(hex.dropFirst(), radix: 16) else { return nil }
        self.init(.sRGB, red: Double(value >> 16) / 255, green: Double(value >> 8 & 255) / 255, blue: Double(value & 255) / 255)
    }
}
