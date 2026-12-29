// Pictures, sound, video, files and SVG that travel inside a message. Nothing here reads from the network.
import AVKit
import SwiftUI
import UniformTypeIdentifiers

@MainActor private enum RichData {
    private static let pictures = NSCache<NSString, NSImage>()
    static func bytes(_ url: String) -> Data? {
        guard let comma = url.firstIndex(of: ",") else { return nil }
        return Data(base64Encoded: String(url[url.index(after: comma)...]), options: .ignoreUnknownCharacters)
    }
    static func picture(_ url: String) -> NSImage? {
        if let known = pictures.object(forKey: url as NSString) { return known }
        guard let data = bytes(url), let image = NSImage(data: data), image.size.width > 0 else { return nil }
        pictures.setObject(image, forKey: url as NSString)
        return image
    }
    static func fileExtension(_ url: String) -> String {
        UTType(mimeType: String(url.dropFirst(5).prefix { $0 != ";" }))?.preferredFilenameExtension ?? "bin"
    }
}

struct RichImage: View {
    let alt: String, url: String
    var body: some View {
        if let image = RichData.picture(url) {
            Image(nsImage: image).resizable().scaledToFit()
                .frame(maxWidth: image.size.width, maxHeight: min(image.size.height, 320), alignment: .leading)
                .clipShape(.rect(cornerRadius: 8))
                .accessibilityLabel(alt.isEmpty ? "Picture" : alt).help(alt)
                .contextMenu {
                    Button("Copy picture") { NSPasteboard.general.clearContents(); NSPasteboard.general.writeObjects([image]) }
                }
            RichSaveButton(title: "Save picture", name: alt.contains(".") ? alt : "picture." + RichData.fileExtension(url)) { RichData.bytes(url) }.controlSize(.small)
        } else {
            Label("The picture \(alt) could not be read.", systemImage: "photo").foregroundStyle(.secondary)
        }
    }
}

struct RichMedia: View {
    let label: String, url: String
    /// "Media: notes.txt (text/plain)" to "notes.txt".
    private var name: String {
        let plain = label.replacingOccurrences(of: #"^[Mm]edia:\s*"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: #"\s*\([^)]+\)\s*$"#, with: "", options: .regularExpression).trimmingCharacters(in: .whitespaces)
        return plain.isEmpty ? "attachment" : plain
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Label(label, systemImage: url.hasPrefix("data:audio") ? "waveform" : url.hasPrefix("data:video") ? "film" : "doc").font(.callout).lineLimit(2).help(label)
            if url.hasPrefix("data:audio") { RichAudio(url: url) }
            if url.hasPrefix("data:video") { RichVideo(url: url) }
            RichSaveButton(title: "Save file", name: name) { RichData.bytes(url) }.controlSize(.small)
        }
        .padding(10).background(Color.group, in: .rect(cornerRadius: 8))
    }
}

private struct RichAudio: View {
    let url: String
    @Local private var player: AVAudioPlayer?
    @Local private var playing = false
    @Local private var unreadable = false
    var body: some View {
        if unreadable {
            Text("This Mac cannot play this sound. Save it and open it in another app.").font(.caption).foregroundStyle(.secondary)
        } else {
            Button(playing ? "Stop" : "Play", systemImage: playing ? "stop.fill" : "play.fill") { toggle() }
                .task(id: playing) {
                    while playing, !Task.isCancelled {
                        try? await Task.sleep(for: .milliseconds(300))
                        if player?.isPlaying != true { playing = false }
                    }
                }
                .onDisappear { player?.stop(); playing = false }
        }
    }
    private func toggle() {
        if playing { player?.stop(); player?.currentTime = 0; playing = false; return }
        if player == nil { player = RichData.bytes(url).flatMap { try? AVAudioPlayer(data: $0) } }
        guard let player else { unreadable = true; return }
        playing = player.play()
        unreadable = !playing
    }
}

private struct RichVideo: View {
    let url: String
    @Local private var player: AVPlayer?
    var body: some View {
        Group {
            if let player { RichPlayerView(player: player).frame(maxWidth: 420).frame(height: 236).onDisappear { player.pause() } }
            else { Button("Show video", systemImage: "play.rectangle") { open() } }
        }
    }
    /// The player reads from a file, so the video is written to the temporary folder first.
    private func open() {
        let file = URL.temporaryDirectory.appending(path: "nexus-video-\(url.hashValue.magnitude).\(RichData.fileExtension(url))")
        guard let data = RichData.bytes(url), (try? data.write(to: file, options: .atomic)) != nil else { return }
        player = AVPlayer(url: file)
    }
}

/// AppKit's own player: SwiftUI's VideoPlayer stops the app when it is built without Xcode.
private struct RichPlayerView: NSViewRepresentable {
    let player: AVPlayer
    func makeNSView(context: Context) -> AVPlayerView { let view = AVPlayerView(); view.player = player; return view }
    func updateNSView(_ view: AVPlayerView, context: Context) { view.player = player }
}

/// Removes everything in an SVG that could run or fetch something, then draws it.
@MainActor private enum RichVector {
    private static let cache = NSCache<NSString, NSImage>()
    static func picture(_ xml: String) -> NSImage? {
        if let known = cache.object(forKey: xml as NSString) { return known }
        guard xml.utf8.count < 400_000, !xml.contains("<!DOCTYPE"), !xml.contains("<!ENTITY"),
              let document = try? XMLDocument(xmlString: xml, options: .nodeLoadExternalEntitiesNever),
              let root = document.rootElement(), root.localName?.lowercased() == "svg" else { return nil }
        clean(root, depth: 0)
        // A namespace declaration is not an ordinary attribute; adding a second one would make the file unreadable.
        if root.namespace(forPrefix: "") == nil { root.addAttribute(XMLNode.attribute(withName: "xmlns", stringValue: "http://www.w3.org/2000/svg") as! XMLNode) }
        guard let image = NSImage(data: Data(root.xmlString.utf8)), image.size.width > 0, image.size.height > 0 else { return nil }
        cache.setObject(image, forKey: xml as NSString)
        return image
    }
    private static func clean(_ element: XMLElement, depth: Int) {
        for attribute in element.attributes ?? [] {
            let name = attribute.name?.lowercased() ?? "", value = (attribute.stringValue ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            let link = name == "href" || name == "xlink:href" || name == "src"
            if name.hasPrefix("on") || (link && !value.hasPrefix("#") && !value.hasPrefix("data:image/")) || (value.contains("url(") && value.contains("//")) {
                element.removeAttribute(forName: attribute.name ?? "")
            }
        }
        for index in stride(from: (element.childCount) - 1, through: 0, by: -1) {
            guard let child = element.child(at: index) as? XMLElement else { continue }
            let name = child.localName?.lowercased() ?? ""
            let styleFetches = name == "style" && ((child.stringValue ?? "").contains("@import") || (child.stringValue ?? "").contains("//"))
            if ["script", "iframe", "object", "embed", "foreignobject"].contains(name) || styleFetches || depth > 40 { element.removeChild(at: index) }
            else { clean(child, depth: depth + 1) }
        }
    }
}

struct RichSVG: View {
    let xml: String
    @Local private var source = false
    var body: some View {
        if let image = RichVector.picture(xml) {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 8) {
                    Text("SVG diagram").font(.callout.weight(.medium))
                    Spacer(minLength: 0)
                    Button(source ? "Preview" : "Source", systemImage: source ? "eye" : "chevron.left.forwardslash.chevron.right") { source.toggle() }
                    RichCopyButton(text: xml)
                    RichSaveButton(title: "Save SVG", name: "diagram.svg", icon: true) { Data(xml.utf8) }
                }.buttonStyle(.borderless).controlSize(.small)
                if source { RichCodeBlock(language: "svg", code: xml) }
                else {
                    Image(nsImage: image).resizable().scaledToFit().frame(maxWidth: max(image.size.width, 120), maxHeight: min(max(image.size.height, 60), 420))
                        .padding(8).background(.white, in: .rect(cornerRadius: 6)).accessibilityLabel("SVG diagram")
                }
            }
            .padding(10).background(Color.group, in: .rect(cornerRadius: 8))
        } else {
            RichCodeBlock(language: "svg", code: xml)
        }
    }
}
