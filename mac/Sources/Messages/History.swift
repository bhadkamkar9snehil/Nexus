// The messages of a conversation. New ones are followed only while the newest is on screen, so reading older ones keeps its place.
import SwiftUI

private struct HistoryBottom: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
}

struct ConversationHistory: View {
    let model: ConversationModel, name: String, empty: String
    let toggleSaved: (String) -> Void
    let changed: () async -> Void
    @Local private var atBottom = true
    @Local private var height: CGFloat = 0
    /// Where the list stands means nothing until it has first been brought to the newest message.
    @Local private var settled = false
    private static let end = "end"

    var body: some View {
        let rows = model.rows
        ScrollViewReader { scroll in
            ScrollView {
                LazyVStack(spacing: 0) {
                    if model.messages?.isEmpty != false { Empty(empty) }
                    else if rows.isEmpty { Empty("No messages match this filter.") }
                    ForEach(rows) { row in
                        VStack(spacing: 0) {
                            if let day = row.day { Text(day).font(.caption).foregroundStyle(.secondary).padding(.top, 14).padding(.bottom, 4).accessibilityAddTraits(.isHeader) }
                            MessageRow(row: row, name: name, saved: model.saved.contains(row.id), inThread: !model.thread.isEmpty,
                                       toggleSaved: { toggleSaved(row.id) }, trace: { model.traced = row.id; model.view = .calls }, changed: changed)
                                .padding(.top, row.grouped ? 3 : 10)
                        }
                        .id(row.id)
                    }
                    Color.clear.frame(height: 16).id(Self.end)
                }
                .frame(maxWidth: 860).frame(maxWidth: .infinity)
                .padding(.horizontal, 16)
                .background(GeometryReader { area in Color.clear.preference(key: HistoryBottom.self, value: area.frame(in: .named("history")).maxY) })
            }
            .coordinateSpace(name: "history")
            .defaultScrollAnchor(.bottom)
            .background(GeometryReader { area in Color.clear.onAppear { height = area.size.height }.onChange(of: area.size.height) { height = area.size.height; if atBottom { scroll.scrollTo(Self.end, anchor: .bottom) } } })
            .onPreferenceChange(HistoryBottom.self) { bottom in MainActor.assumeIsolated { if settled && height > 0 { atBottom = bottom - height < 80 } } }
            .onChange(of: rows.last?.id, initial: true) { if atBottom && !rows.isEmpty { follow(scroll) } }
            // Another thread or filter starts at its newest message.
            .onChange(of: model.thread) { atBottom = true; scroll.scrollTo(Self.end, anchor: .bottom) }
            .onChange(of: model.filter) { scroll.scrollTo(Self.end, anchor: .bottom) }
            .overlay(alignment: .bottom) {
                if !atBottom {
                    Button("Jump to latest", systemImage: "arrow.down") { atBottom = true; scroll.scrollTo(Self.end, anchor: .bottom) }
                        .buttonStyle(.bordered).background(.background, in: .rect(cornerRadius: 6)).padding(8)
                }
            }
            .accessibilityLabel("Messages")
        }
    }

    /// Twice, because rows far from the screen only have a guessed height until they are laid out.
    private func follow(_ scroll: ScrollViewProxy) {
        scroll.scrollTo(Self.end, anchor: .bottom)
        Task {
            try? await Task.sleep(for: .milliseconds(120))
            scroll.scrollTo(Self.end, anchor: .bottom)
            settled = true
        }
    }
}
