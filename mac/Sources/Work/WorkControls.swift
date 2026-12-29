// Small controls the Work and Agents pages share: chips, long text, number fields and a list with a details column.
import SwiftUI

/// Chips that wrap onto the next line.
struct ChipFlow: Layout {
    var spacing: CGFloat = 6
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize { place(width: proposal.width ?? .infinity, subviews: subviews).size }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (view, frame) in zip(subviews, place(width: bounds.width, subviews: subviews).frames) {
            view.place(at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY), proposal: ProposedViewSize(frame.size))
        }
    }
    private func place(width: CGFloat, subviews: Subviews) -> (frames: [CGRect], size: CGSize) {
        var frames: [CGRect] = [], x: CGFloat = 0, y: CGFloat = 0, line: CGFloat = 0, widest: CGFloat = 0
        for view in subviews {
            var size = view.sizeThatFits(.unspecified)
            size.width = min(size.width, width) // a very long name truncates instead of widening the page
            if x > 0, x + size.width > width { x = 0; y += line + spacing; line = 0 }
            frames.append(CGRect(origin: CGPoint(x: x, y: y), size: size))
            x += size.width + spacing
            line = max(line, size.height)
            widest = max(widest, x - spacing)
        }
        return (frames, CGSize(width: widest, height: y + line))
    }
}

/// Several choices from known options; a new value can be typed only when `addLabel` is given.
struct ChipPicker: View {
    let label: String
    @Binding var selection: [String]
    let options: [String]
    var addLabel: String?
    var caption: (String) -> String = { $0 }
    @Local private var adding = false
    @Local private var draft = ""
    @FocusState private var focused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label)
            ChipFlow {
                ForEach(all, id: \.self) { option in
                    Toggle(isOn: Binding(get: { selection.contains(option) }, set: { _ in flip(option) })) {
                        Text(caption(option)).lineLimit(1).truncationMode(.middle)
                    }.toggleStyle(.button).help(option)
                }
                if let addLabel {
                    if adding {
                        TextField(addLabel, text: $draft).labelsHidden().textFieldStyle(.roundedBorder).frame(width: 160)
                            .focused($focused).onSubmit(commit).onExitCommand { draft = ""; adding = false }
                            .onChange(of: draft) { _, new in if new.count > 40 { draft = String(new.prefix(40)) } }
                            .onChange(of: focused) { _, now in if !now { commit() } }
                            .accessibilityLabel(addLabel)
                    } else {
                        Button("+ " + addLabel) { adding = true; focused = true }.buttonStyle(.borderless)
                    }
                }
                if all.isEmpty, addLabel == nil { Text("None available").foregroundStyle(.secondary) }
            }
        }
        .accessibilityElement(children: .contain).accessibilityLabel(label)
    }
    private var all: [String] { var seen = Set<String>(); return (options + selection).filter { seen.insert($0).inserted } }
    private func flip(_ option: String) { if let at = selection.firstIndex(of: option) { selection.remove(at: at) } else { selection.append(option) } }
    private func commit() {
        let value = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        if !value.isEmpty, !selection.contains(value) { selection.append(value) }
        draft = ""; adding = false
    }
}

/// A label over a box for several lines.
struct LongField: View {
    let label: String
    @Binding var text: String
    var lines = 3
    var limit: Int?
    var prompt = ""
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label)
            TextField(label, text: $text, prompt: prompt.isEmpty ? nil : Text(prompt), axis: .vertical)
                .labelsHidden().textFieldStyle(.roundedBorder).lineLimit(lines...max(lines, 10)).multilineTextAlignment(.leading)
                .onChange(of: text) { _, new in if let limit, new.count > limit { text = String(new.prefix(limit)) } }
                .accessibilityLabel(label)
        }
    }
}

/// A switch with a line that says what it does.
struct HintToggle: View {
    let label: String, hint: String?
    @Binding var isOn: Bool
    init(_ label: String, hint: String? = nil, isOn: Binding<Bool>) { self.label = label; self.hint = hint; _isOn = isOn }
    var body: some View {
        Toggle(isOn: $isOn) {
            Text(label)
            if let hint { Text(hint).font(.caption).foregroundStyle(.secondary) }
        }.toggleStyle(.switch)
    }
}

/// An error or warning, in the colour that asks for attention.
struct ProblemText: View {
    let text: String
    init(_ text: String) { self.text = text }
    var body: some View { if !text.isEmpty { Text(text).foregroundStyle(Color.dangerText).textSelection(.enabled).accessibilityAddTraits(.updatesFrequently) } }
}

/// A list with the details of the chosen row beside it; in a narrow window the details take the whole page.
struct ListDetail<Main: View, Detail: View>: View {
    var detailWidth: CGFloat = 380
    let showsDetail: Bool
    @ViewBuilder let main: () -> Main
    @ViewBuilder let detail: () -> Detail
    var body: some View {
        GeometryReader { space in
            let beside = space.size.width >= detailWidth + 380
            HStack(spacing: 0) {
                if beside || !showsDetail { main().frame(maxWidth: .infinity, maxHeight: .infinity) }
                if showsDetail {
                    if beside { Divider() }
                    detail().frame(maxWidth: beside ? detailWidth : .infinity, maxHeight: .infinity, alignment: .topLeading)
                }
            }.frame(width: space.size.width, height: space.size.height, alignment: .topLeading)
        }
    }
}

/// The head of a details column: what it is, and the one way to close it.
struct DetailHead<Note: View>: View {
    let title: String
    let close: () -> Void
    @ViewBuilder let note: () -> Note
    var body: some View {
        HStack(alignment: .top) {
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.headline).lineLimit(3).help(title).textSelection(.enabled).accessibilityAddTraits(.isHeader)
                note()
            }
            Spacer(minLength: 8)
            Button("Close details", systemImage: "xmark", action: close).labelStyle(.iconOnly).buttonStyle(.borderless).help("Close details").keyboardShortcut(.cancelAction)
        }
    }
}

/// "3 of 5 tokens"-style facts, one on each side of a line.
struct FactList: View {
    let items: [(String, String?)]
    init(_ items: [(String, String?)]) { self.items = items }
    var body: some View {
        VStack(spacing: 0) {
            ForEach(items.filter { $0.1?.isEmpty == false }, id: \.0) { label, value in
                HStack(alignment: .firstTextBaseline, spacing: 12) {
                    Text(label).foregroundStyle(.secondary).fixedSize()
                    Spacer(minLength: 0)
                    Text(value ?? "").monospacedDigit().multilineTextAlignment(.trailing).textSelection(.enabled)
                }.padding(.vertical, 5).accessibilityElement(children: .combine)
                Divider()
            }
        }.font(.callout)
    }
}

/// A date and time without seconds, as the service receives it from the Windows pages.
func wireDate(_ date: Date) -> String {
    Date(timeIntervalSince1970: (date.timeIntervalSince1970 / 60).rounded(.down) * 60).formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
}
/// A request id the service uses to start a thing only once.
func requestKey() -> String { UUID().uuidString.lowercased() }
