// The few building blocks every page uses. Standard macOS controls do the rest.
import SwiftUI

/// The coloured words of a state keep enough contrast in light and dark.
extension Color {
    static let warningText = Color(nsColor: NSColor(name: nil) { $0.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? NSColor(srgbRed: 1, green: 0.624, blue: 0.239, alpha: 1) : NSColor(srgbRed: 0.604, green: 0.302, blue: 0, alpha: 1) })
    static let dangerText = Color(nsColor: NSColor(name: nil) { $0.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? NSColor(srgbRed: 1, green: 0.42, blue: 0.431, alpha: 1) : NSColor(srgbRed: 0.843, green: 0, blue: 0.082, alpha: 1) })
    /// A neutral fill for groups, as in System Settings.
    static let group = Color(nsColor: .quaternarySystemFill)
}

/// A small dot and words. Never colour without the word.
struct StateLabel: View {
    let state: String, label: String?
    init(_ state: String, label: String? = nil) { self.state = state; self.label = label }
    var body: some View {
        let tone = Words.tone(state)
        HStack(spacing: 5) {
            Circle().fill(tone.color).frame(width: 7, height: 7).accessibilityHidden(true)
            Text(label ?? Words.plain(state)).foregroundStyle(tone == .warning ? Color.warningText : tone == .danger ? Color.dangerText : Color.secondary)
        }
        .font(.callout).lineLimit(1).fixedSize().accessibilityElement(children: .combine)
    }
}

/// A titled group: one table, one list or one form. Never a panel inside a panel.
struct Panel<Content: View, Accessory: View>: View {
    let title: String, note: String?, padded: Bool
    @ViewBuilder let content: Content
    @ViewBuilder let accessory: Accessory
    init(_ title: String, note: String? = nil, padded: Bool = true, @ViewBuilder content: () -> Content, @ViewBuilder accessory: () -> Accessory = { EmptyView() }) {
        self.title = title; self.note = note; self.padded = padded; self.content = content(); self.accessory = accessory()
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(title).font(.headline).accessibilityAddTraits(.isHeader)
                if let note { Text(note).font(.callout).foregroundStyle(.secondary) }
                Spacer(minLength: 0)
                accessory
            }
            content.padding(padded ? 14 : 0).frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.group, in: .rect(cornerRadius: 12)).clipShape(.rect(cornerRadius: 12))
        }
    }
}

/// Facts and settings that most visits do not need, one click away. The whole title opens it.
struct More<Content: View>: View {
    let title: String, note: String?
    @ViewBuilder let content: () -> Content
    @Local private var open: Bool
    init(_ title: String, note: String? = nil, open: Bool = false, @ViewBuilder content: @escaping () -> Content) {
        self.title = title; self.note = note; self.content = content; _open = Local(wrappedValue: open)
    }
    var body: some View {
        DisclosureGroup(isExpanded: $open) { if open { content().padding(.top, 8).frame(maxWidth: .infinity, alignment: .leading) } } label: {
            Button { open.toggle() } label: {
                HStack(spacing: 8) { Text(title); if let note { Text(note).foregroundStyle(.secondary) }; Spacer(minLength: 0) }.contentShape(.rect)
            }.buttonStyle(.plain)
        }
    }
}

/// Label at the left, value at the right. A fact that was not recorded is left out.
struct Facts: View {
    let items: [(String, String?)]
    init(_ items: [(String, String?)]) { self.items = items }
    var body: some View {
        VStack(spacing: 0) {
            ForEach(items.filter { $0.1?.isEmpty == false }, id: \.0) { label, value in
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(label).foregroundStyle(.secondary)
                    Spacer(minLength: 8)
                    Text(value ?? "").monospacedDigit().multilineTextAlignment(.trailing).textSelection(.enabled)
                }.padding(.vertical, 4).accessibilityElement(children: .combine)
                Divider()
            }
        }.font(.callout)
    }
}

/// Before the first answer, when there is nothing, or when the service does not answer.
struct Empty: View {
    let text: String, symbol: String?
    init(_ text: String, symbol: String? = nil) { self.text = text; self.symbol = symbol }
    var body: some View {
        VStack(spacing: 8) {
            if let symbol { Image(systemName: symbol).font(.title).foregroundStyle(.tertiary).accessibilityHidden(true) }
            Text(text).foregroundStyle(.secondary).multilineTextAlignment(.center)
        }.frame(maxWidth: .infinity).padding(24)
    }
}

/// What an `Action` has to say.
struct ActionNote: View {
    let action: Action
    var body: some View {
        if !action.note.isEmpty {
            Text(action.note).font(.callout).foregroundStyle(action.failed ? Color.dangerText : Color.secondary).textSelection(.enabled).accessibilityAddTraits(.updatesFrequently)
        }
    }
}

/// A page of groups that scrolls, with readable width. Tables and conversations fill the window instead.
struct ScrollPage<Content: View>: View {
    let width: CGFloat
    @ViewBuilder let content: Content
    init(width: CGFloat = 1200, @ViewBuilder content: () -> Content) { self.width = width; self.content = content() }
    var body: some View {
        ScrollView { VStack(alignment: .leading, spacing: 20) { content }.frame(maxWidth: width, alignment: .leading).padding(20).frame(maxWidth: .infinity, alignment: .topLeading) }
    }
}

extension View {
    /// A row of the table is copied as text with a right click or Command-C, as in any Mac list.
    func copiesRow<ID: Hashable>(_ selected: ID?, text: @escaping (ID) -> String) -> some View {
        contextMenu(forSelectionType: ID.self) { ids in
            if let id = ids.first {
                Button("Copy", systemImage: "doc.on.doc") {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(text(id), forType: .string)
                }
            }
        }
        .copyable(selected.map { [text($0)] } ?? [])
    }
}
