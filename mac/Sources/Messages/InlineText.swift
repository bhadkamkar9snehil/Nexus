// Bold, italic, strike, code and links inside one block, and the pictures and files written into it.
import Foundation
import SwiftUI

enum InlineMarkup {
    /// Longer texts are cut into several pieces: one view of 100,000 characters takes seconds to lay out.
    private static let piece = 3000

    /// A paragraph, split where a picture or an attached file stands.
    static func paragraphs(_ source: String) -> [RichBlock] {
        var out: [RichBlock] = []
        var from = source.startIndex
        func add(_ upTo: String.Index) {
            let part = source[from..<upTo].trimmingCharacters(in: .newlines)
            guard !part.trimmingCharacters(in: .whitespaces).isEmpty else { return }
            out += cut(part).map { .paragraph(text($0)) }
        }
        var search = source.startIndex
        var close = source.startIndex
        while let middle = source.range(of: "](data:", range: search..<source.endIndex) {
            search = middle.upperBound
            // The label is short, so only the text just before is searched; the next `)` is remembered, not searched again.
            let near = source.index(middle.lowerBound, offsetBy: -600, limitedBy: from) ?? from
            guard let open = source[near..<middle.lowerBound].lastIndex(of: "[") else { continue }
            if close < middle.upperBound {
                guard let found = source[middle.upperBound...].firstIndex(of: ")") else { break }
                close = found
            }
            guard source.utf8.distance(from: middle.upperBound, to: close) < 200_000 else { continue }
            let label = String(source[source.index(after: open)..<middle.lowerBound])
            let url = String(source[source.index(middle.lowerBound, offsetBy: 2)..<close].prefix { !$0.isWhitespace })
            let isImage = open > from && source[source.index(before: open)] == "!"
            guard let block = attachment(label: label, url: url, image: isImage) else { continue }
            add(isImage ? source.index(before: open) : open)
            out.append(block)
            from = source.index(after: close)
            search = from
        }
        add(source.endIndex)
        return out
    }
    /// Only kinds that are safe to show or to save. Anything else stays as written.
    private static func attachment(label: String, url: String, image: Bool) -> RichBlock? {
        let type = url.dropFirst(5).prefix { $0 != ";" && $0 != "," }.lowercased()
        guard url.dropFirst(5 + type.count).hasPrefix(";base64,") else { return nil }
        if ["image/png", "image/jpeg", "image/gif", "image/webp"].contains(type) { return .image(alt: label, url: url) }
        if image { return nil }
        let media = ["audio/mpeg", "audio/mp3", "audio/wav", "audio/ogg", "audio/webm", "audio/aac", "audio/mp4", "video/mp4", "video/webm", "video/ogg",
                     "application/pdf", "application/json", "application/zip", "application/octet-stream", "text/plain", "text/csv", "text/markdown"]
        return media.contains(type) ? .media(label: label, url: url) : nil
    }
    private static func cut(_ text: String) -> [String] {
        guard text.utf8.count > piece else { return [text] }
        var out: [String] = []
        var rest = Substring(text)
        while !rest.isEmpty {
            var end = rest.index(rest.startIndex, offsetBy: piece, limitedBy: rest.endIndex) ?? rest.endIndex
            if end < rest.endIndex {
                let head = rest[..<end]
                if let at = head.lastIndex(of: "\n") ?? head.lastIndex(of: " "), at > rest.startIndex { end = rest.index(after: at) }
            }
            out.append(rest[..<end].trimmingCharacters(in: .newlines))
            rest = rest[end...]
        }
        return out
    }

    static func text(_ source: String) -> AttributedString {
        var source = source
        // A remote picture is never loaded by itself; it becomes a link that the reader may follow.
        if source.contains("![") {
            source = source.replacingOccurrences(of: #"!\[([^\]\n]{0,300})\]\((https?://[^)\s]+)(?:\s+"[^"\n]*")?\)"#, with: "[Picture: $1]($2)", options: .regularExpression)
            source = source.replacingOccurrences(of: "[Picture: ]", with: "[Picture]")
        }
        // A backslash in a path such as C:\\Users\\_temp stays visible, as on Windows.
        if source.contains("\\") {
            source = source.components(separatedBy: "`").enumerated().map { $0 % 2 == 0 ? $1.replacingOccurrences(of: "\\", with: "\\\\") : $1 }.joined(separator: "`")
        }
        // Addresses written without brackets already become links here.
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace, failurePolicy: .returnPartiallyParsedIfPossible)
        var result = (try? AttributedString(markdown: source, options: options)) ?? AttributedString(source)
        var unsafe: [Range<AttributedString.Index>] = []
        for run in result.runs where run.link != nil {
            if !["http", "https", "mailto"].contains(run.link?.scheme?.lowercased()) { unsafe.append(run.range) }
        }
        for range in unsafe { result[range].link = nil }
        for run in result.runs {
            if run.inlinePresentationIntent?.contains(.code) == true {
                result[run.range].font = .system(.callout, design: .monospaced)
                result[run.range].backgroundColor = Color.primary.opacity(0.08)
            }
            if run.link != nil { result[run.range].underlineStyle = .single }
        }
        return result
    }
}
