// Small controls that several pages share: a list with a details column, its facts, and marks that wrap.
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
