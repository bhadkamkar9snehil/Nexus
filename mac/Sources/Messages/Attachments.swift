// Turns a file or a pasted picture into an attachment small enough for the relay.
import ImageIO
import SwiftUI
import UniformTypeIdentifiers

enum AttachmentSource: Sendable {
    case file(URL)
    case picture(Data, name: String, mime: String)
}

enum AttachmentReader {
    /// The types a browser reports, which the receiving side looks for.
    private static let types = ["png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "gif": "image/gif", "webp": "image/webp", "mp3": "audio/mpeg", "wav": "audio/wav", "ogg": "audio/ogg",
        "weba": "audio/webm", "aac": "audio/aac", "m4a": "audio/mp4", "mp4": "video/mp4", "webm": "video/webm", "ogv": "video/ogg", "md": "text/markdown", "csv": "text/csv", "txt": "text/plain"]

    static func mime(for name: String) -> String {
        let ending = (name as NSString).pathExtension.lowercased()
        return types[ending] ?? UTType(filenameExtension: ending)?.preferredMIMEType ?? "application/octet-stream"
    }

    @concurrent static func prepare(_ source: AttachmentSource) async throws -> MediaAttachment {
        let name: String, mime: String, data: Data, size: Int
        switch source {
        case .picture(let bytes, let given, let type): (name, mime, data, size) = (given, type, bytes, bytes.count)
        case .file(let url):
            let secured = url.startAccessingSecurityScopedResource()
            defer { if secured { url.stopAccessingSecurityScopedResource() } }
            name = url.lastPathComponent
            mime = Self.mime(for: name)
            let values = try? url.resourceValues(forKeys: [.fileSizeKey, .isDirectoryKey])
            guard values?.isDirectory != true else { throw NexusError("\(name) is a folder. Attach files, or send a folder with nexus_transfer_file.") }
            size = values?.fileSize ?? 0
            // Only pictures can be made smaller; anything else this large is refused before it is read.
            if size > (MediaAttachment.kind(of: mime) == .image ? 80_000_000 : MediaAttachment.limit) { throw tooLarge(name) }
            guard let read = try? Data(contentsOf: url) else { throw NexusError("Failed to read file") }
            data = read
        }
        let kind = MediaAttachment.kind(of: mime)
        let url = kind == .image ? try picture(data, mime) : "data:\(kind == .file ? "application/octet-stream" : mime);base64," + data.base64EncodedString()
        guard url.utf16.count <= MediaAttachment.limit else { throw tooLarge(name) }
        return MediaAttachment(id: UUID().uuidString.lowercased(), name: name.isEmpty ? "attachment" : name, mime: mime, size: size, dataUrl: url, kind: kind)
    }
    private static func tooLarge(_ name: String) -> NexusError { NexusError("\(name) exceeds the 85 KB relay-safe media limit.") }

    /// Small pictures travel as they are; larger ones at most 1280 points wide, as JPEG of falling quality.
    private static func picture(_ data: Data, _ mime: String) throws -> String {
        let raw = "data:\(mime);base64," + data.base64EncodedString()
        if raw.utf16.count <= 48_000 || mime == "image/gif" { return raw }
        let options = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceThumbnailMaxPixelSize: 1280, kCGImageSourceCreateThumbnailWithTransform: true] as CFDictionary
        guard let source = CGImageSourceCreateWithData(data as CFData, nil), let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options) else { throw NexusError("Invalid image") }
        // JPEG has no transparency: what was clear becomes white, not black.
        guard let canvas = CGContext(data: nil, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return raw }
        let whole = CGRect(x: 0, y: 0, width: image.width, height: image.height)
        canvas.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1)); canvas.fill(whole)
        canvas.draw(image, in: whole)
        guard let flat = canvas.makeImage() else { return raw }
        var last = raw
        for quality in [0.82, 0.65, 0.45, 0.3] {
            let out = NSMutableData()
            guard let writer = CGImageDestinationCreateWithData(out, UTType.jpeg.identifier as CFString, 1, nil) else { return raw }
            CGImageDestinationAddImage(writer, flat, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
            guard CGImageDestinationFinalize(writer) else { return raw }
            last = "data:image/jpeg;base64," + (out as Data).base64EncodedString()
            if last.utf16.count <= MediaAttachment.limit { return last }
        }
        return last
    }
}
