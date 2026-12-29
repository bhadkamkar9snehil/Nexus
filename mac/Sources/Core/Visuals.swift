// A page opens with a picture of its data; the full list is one click behind it. Every page does this the same way.
import Charts
import SwiftUI

enum Showing: String { case picture, list }

/// The switch in the toolbar. Each page remembers its own choice: `@AppStorage("showing.calls") private var showing = Showing.picture`.
struct ShowingPicker: View {
    @Binding var showing: Showing
    var body: some View {
        Picker("Show as", selection: $showing) {
            Label("Picture", systemImage: "chart.bar.xaxis").tag(Showing.picture)
            Label("List", systemImage: "list.bullet").tag(Showing.list)
        }.pickerStyle(.segmented).labelStyle(.iconOnly).help("Show a picture or the full list")
    }
}

/// Says in one sentence what the picture shows, so nobody has to work it out.
struct PictureTitle: View {
    let text: String, note: String?
    init(_ text: String, note: String? = nil) { self.text = text; self.note = note }
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(text).font(.title3.weight(.semibold)).accessibilityAddTraits(.isHeader)
            if let note { Text(note).font(.callout).foregroundStyle(.secondary) }
        }.fixedSize(horizontal: false, vertical: true)
    }
}

/// One meaning for each colour in every picture. Words or a legend always say the same.
extension Color {
    static let markNormal = Color.accentColor.opacity(0.65)
    static let markActive = Color.accentColor
    static let markFailed = Color.red
    static let markWaiting = Color.orange
    static let markQuiet = Color.secondary.opacity(0.35)
    /// For up to five things of equal rank, such as tools. Never red or orange: those mean failed and waiting.
    static let markSeries: [Color] = [.blue, .teal, .indigo, .brown, .mint]
}
