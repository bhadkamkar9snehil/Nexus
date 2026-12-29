// Code in a message, and the two small buttons that copy and save.
import SwiftUI
import UniformTypeIdentifiers

struct RichCodeBlock: View {
    let language: String, code: String
    @Local private var open = false
    private static let preview = 6
    private static let widest = 4000

    var body: some View {
        let lines = code.split(separator: "\n", omittingEmptySubsequences: false)
        let long = lines.count > 16, clipped = long && !open
        let cut = (clipped ? lines.prefix(Self.preview) : lines[...]).contains { $0.utf8.count > Self.widest }
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 10) {
                Text("\(language.isEmpty ? "text" : language) · \(Words.many(lines.count, "line"))").font(.caption.monospaced()).foregroundStyle(.secondary).lineLimit(1)
                Spacer(minLength: 0)
                if long { Button(open ? "Show preview" : "Show all \(lines.count) lines") { open.toggle() }.buttonStyle(.link).font(.caption) }
                RichCopyButton(text: code)
            }
            .padding(.horizontal, 10).padding(.vertical, 4)
            Divider()
            if long && open {
                ScrollView([.vertical, .horizontal]) {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        ForEach(Array(stride(from: 0, to: lines.count, by: 40)), id: \.self) { start in text(lines[start..<min(start + 40, lines.count)]) }
                    }.padding(10)
                }
                .frame(height: 340).defaultScrollAnchor(.topLeading)
            } else {
                ScrollView(.horizontal) { text(clipped ? lines.prefix(Self.preview) : lines[...]).padding(10) }
            }
            if clipped { note("\(lines.count - Self.preview) more lines · expand or copy the full block") }
            if cut { note("Very long lines are cut on screen; Copy has everything.") }
        }
        .background(Color.group, in: .rect(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).stroke(Color.primary.opacity(0.08)))
        .accessibilityElement(children: .contain).accessibilityLabel("Code block")
    }
    private func text(_ lines: ArraySlice<Substring>) -> some View {
        let shown = lines.map { $0.utf8.count > Self.widest ? String($0.prefix(Self.widest)) + "…" : String($0) }.joined(separator: "\n")
        return Text(verbatim: shown).font(.system(.callout, design: .monospaced)).textSelection(.enabled).fixedSize()
    }
    private func note(_ words: String) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Divider()
            Text(words).font(.caption).foregroundStyle(.secondary).padding(.horizontal, 10).padding(.vertical, 4)
        }
    }
}

enum RichClipboard {
    @MainActor static func copy(_ text: String) -> Bool {
        NSPasteboard.general.clearContents()
        return NSPasteboard.general.setString(text, forType: .string)
    }
}

struct RichCopyButton: View {
    let text: String
    var label = "Copy"
    @Local private var said: String?
    var body: some View {
        Button {
            said = RichClipboard.copy(text) ? "Copied" : "Copy failed"
            Task { try? await Task.sleep(for: .seconds(1.5)); said = nil }
        } label: { Label(said ?? label, systemImage: said == "Copied" ? "checkmark" : "doc.on.doc") }
        .buttonStyle(.borderless).controlSize(.small).font(.caption)
    }
}

private struct RichFile: FileDocument {
    static var readableContentTypes: [UTType] { [.data] }
    var data: Data
    init(_ data: Data) { self.data = data }
    init(configuration: ReadConfiguration) throws { data = configuration.file.regularFileContents ?? Data() }
    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper { FileWrapper(regularFileWithContents: data) }
}

/// Asks where to save, then writes what `data` gives. The content is only made when somebody asks for it.
struct RichSaveButton: View {
    let title: String, name: String
    var icon = false
    let data: () -> Data?
    @Local private var file: Data?
    @Local private var asking = false
    @Local private var problem: String?
    var body: some View {
        HStack(spacing: 6) {
            Button {
                if let made = data() { file = made; problem = nil; asking = true } else { problem = "This could not be saved." }
            } label: {
                if icon { Label(title, systemImage: "square.and.arrow.down").labelStyle(.iconOnly) } else { Label(title, systemImage: "square.and.arrow.down") }
            }
            .help(title).accessibilityLabel(title)
            if let problem { Text(problem).font(.caption).foregroundStyle(Color.dangerText) }
        }
        .fileExporter(isPresented: $asking, document: file.map(RichFile.init), contentType: UTType(filenameExtension: (name as NSString).pathExtension) ?? .data, defaultFilename: name) { result in
            if case .failure(let error) = result { problem = error.localizedDescription }
            file = nil
        }
    }
}
