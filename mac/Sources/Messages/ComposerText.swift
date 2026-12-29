// The message box. A plain AppKit text view, because SwiftUI's cannot take a pasted file or picture, format the
// selected words on macOS 14, or send with ⌘Return.
import SwiftUI

/// Lets the formatting buttons reach the text box.
@MainActor final class ComposerCommands {
    fileprivate weak var box: NSTextView?
    /// Puts `before` and `after` around the selection, or around a placeholder that stays selected.
    func format(_ before: String, _ after: String, _ placeholder: String) {
        guard let box, box.isEditable else { return }
        let range = box.selectedRange()
        let selected = range.length > 0 ? (box.string as NSString).substring(with: range) : placeholder
        box.window?.makeFirstResponder(box)
        box.insertText(before + selected + after, replacementRange: range)
        box.setSelectedRange(NSRange(location: range.location + before.utf16.count, length: selected.utf16.count))
    }
}

struct ComposerText: NSViewRepresentable {
    static let limit = 65_536
    @Binding var text: String
    let enabled: Bool, commands: ComposerCommands
    let send: () -> Void, attach: ([AttachmentSource]) -> Void, cut: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeNSView(context: Context) -> NSScrollView {
        let box = ComposerTextView(frame: .zero)
        box.delegate = context.coordinator
        box.isRichText = false
        box.allowsUndo = true
        box.drawsBackground = false
        box.font = .systemFont(ofSize: NSFont.systemFontSize)
        box.textColor = .labelColor
        box.textContainerInset = NSSize(width: 3, height: 6)
        box.isVerticallyResizable = true
        box.autoresizingMask = .width
        box.textContainer?.widthTracksTextView = true
        box.registerForDraggedTypes([.fileURL])
        box.setAccessibilityLabel("Message")
        box.toolTip = "⌘Return to send · Paste or drop images and files"
        let scroll = NSScrollView()
        scroll.documentView = box
        scroll.drawsBackground = false
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        commands.box = box
        return scroll
    }
    func updateNSView(_ scroll: NSScrollView, context: Context) {
        context.coordinator.parent = self
        guard let box = scroll.documentView as? ComposerTextView else { return }
        if box.string != text { box.string = text }
        box.isEditable = enabled
        box.textColor = enabled ? .labelColor : .disabledControlTextColor
        box.send = send
        box.attach = enabled ? attach : nil
        commands.box = box
    }
    /// Two lines at first, growing with the text up to a limit.
    func sizeThatFits(_ proposal: ProposedViewSize, nsView scroll: NSScrollView, context: Context) -> CGSize? {
        let width = proposal.width ?? 400
        let measured = (text.isEmpty ? " " : String(text.suffix(4000))) as NSString
        let height = measured.boundingRect(with: NSSize(width: max(width - 16, 50), height: 10_000), options: [.usesLineFragmentOrigin, .usesFontLeading],
                                           attributes: [.font: NSFont.systemFont(ofSize: NSFont.systemFontSize)]).height
        return CGSize(width: width, height: min(max(ceil(height) + 14, 46), 180))
    }

    @MainActor final class Coordinator: NSObject, NSTextViewDelegate {
        var parent: ComposerText
        init(_ parent: ComposerText) { self.parent = parent }
        func textDidChange(_ notification: Notification) {
            guard let box = notification.object as? NSTextView else { return }
            if box.string.utf16.count > ComposerText.limit { box.string = box.string.limited(to: ComposerText.limit); parent.cut() }
            parent.text = box.string
        }
    }
}

private final class ComposerTextView: NSTextView {
    var send: () -> Void = {}
    var attach: (([AttachmentSource]) -> Void)?

    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        let isReturn = event.keyCode == 36 || event.keyCode == 76
        guard isReturn, !event.modifierFlags.intersection([.command, .control]).isEmpty, window?.firstResponder === self else { return super.performKeyEquivalent(with: event) }
        if !hasMarkedText() { send() }
        return true
    }
    override func keyDown(with event: NSEvent) {
        // ⌃Return arrives as a key press, not as a shortcut.
        if (event.keyCode == 36 || event.keyCode == 76), event.modifierFlags.contains(.control), !hasMarkedText() { send() } else { super.keyDown(with: event) }
    }
    override func paste(_ sender: Any?) {
        if let attach, take(NSPasteboard.general, attach) { return }
        pasteAsPlainText(sender)
    }
    /// Files, or a picture that is not text, become attachments.
    private func take(_ board: NSPasteboard, _ attach: ([AttachmentSource]) -> Void) -> Bool {
        if let urls = board.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL], !urls.isEmpty { attach(urls.map { .file($0) }); return true }
        guard board.string(forType: .string) == nil else { return false }
        if let png = board.data(forType: .png) { attach([.picture(png, name: "image.png", mime: "image/png")]); return true }
        if let tiff = board.data(forType: .tiff), let png = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:]) {
            attach([.picture(png, name: "image.png", mime: "image/png")]); return true
        }
        return false
    }
    override var readablePasteboardTypes: [NSPasteboard.PasteboardType] { super.readablePasteboardTypes + [.fileURL, .png, .tiff] }
    override func draggingEntered(_ sender: any NSDraggingInfo) -> NSDragOperation {
        sender.draggingPasteboard.types?.contains(.fileURL) == true && attach != nil ? .copy : super.draggingEntered(sender)
    }
    override func draggingUpdated(_ sender: any NSDraggingInfo) -> NSDragOperation {
        sender.draggingPasteboard.types?.contains(.fileURL) == true && attach != nil ? .copy : super.draggingUpdated(sender)
    }
    override func performDragOperation(_ sender: any NSDraggingInfo) -> Bool {
        if sender.draggingPasteboard.types?.contains(.fileURL) == true, let attach, take(sender.draggingPasteboard, attach) { return true }
        return super.performDragOperation(sender)
    }
}
