// The window: six tabs in the toolbar, the views of a tab in a row below it, and the page.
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

    var body: some View {
        page.frame(maxWidth: .infinity, maxHeight: .infinity)
            .safeAreaInset(edge: .top, spacing: 0) {
                VStack(spacing: 0) {
                    notice
                    if hasTabs { HStack { tabs; Spacer(minLength: 0) }.padding(.horizontal, 14).padding(.vertical, 7).background(.bar); Divider() }
                }
            }
            .navigationTitle(router.route.place.label)
            .toolbar { toolbar }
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
        case .home: HomePage(chosen: route.arg)
        case .devices: DevicesPages(tab: route.tab)
        case .messages: MessagesPage(peer: route.arg)
        case .calls: CallsPages(tab: route.tab, arg: route.arg)
        case .tools: ToolsPage()
        case .settings: SettingsPages(tab: route.tab)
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
        ToolbarItem(placement: .principal) {
            Picker("Page", selection: Binding(get: { router.route.place }, set: { if $0 != router.route.place { router.open($0) } })) {
                ForEach(Place.allCases) { place in
                    let count = badge(place)
                    Text(place.label + (count > 0 ? " \(count)" : "")).accessibilityLabel(place.label + (count > 0 ? ", \(count) new" : "")).tag(place)
                }
            }.pickerStyle(.segmented).labelsHidden().fixedSize()
        }
    }
    private var hasTabs: Bool { !router.route.place.tabs.isEmpty }
    private var tabs: some View {
        Picker("View", selection: Binding(get: { router.route.tab }, set: { router.open(router.route.place, $0) })) {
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
