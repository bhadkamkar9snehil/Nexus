// Makes mac/AppIcon.icns from mac/AppIcon.icon: xcrun swift mac/icon.swift
// AppIcon.icon is the layered design; change it in Apple's Icon Composer, which this script also needs. 32 pixels, the smallest size, is drawn here, simpler and bolder.
import AppKit

let folder = URL(fileURLWithPath: #filePath).deletingLastPathComponent(), set = FileManager.default.temporaryDirectory.appending(path: "Nexus-\(getpid()).iconset")
let composer = URL(fileURLWithPath: "/Applications/Icon Composer.app/Contents/Executables/ictool")

func run(_ tool: URL, _ arguments: [String]) throws {
    let process = Process()
    process.executableURL = tool
    process.arguments = arguments
    process.standardOutput = FileHandle.nullDevice
    try process.run()
    process.waitUntilExit()
    if process.terminationStatus != 0 { fatalError("\(tool.lastPathComponent) failed") }
}
func color(_ hex: Int, _ alpha: Double = 1) -> CGColor {
    CGColor(srgbRed: Double(hex >> 16 & 255) / 255, green: Double(hex >> 8 & 255) / 255, blue: Double(hex & 255) / 255, alpha: alpha)
}
func gradient(_ path: CGPath, _ top: Int, _ bottom: Int, in context: CGContext) {
    let box = path.boundingBoxOfPath, shades = CGGradient(colorsSpace: nil, colors: [color(top), color(bottom)] as CFArray, locations: nil)!
    context.saveGState()
    context.addPath(path)
    context.clip()
    context.drawLinearGradient(shades, start: CGPoint(x: 0, y: box.maxY), end: CGPoint(x: 0, y: box.minY), options: [])
    context.restoreGState()
}
/// The three woven rings without the small pieces in the middle: each ring ends where the next one passes over it.
func drawSmall(in context: CGContext, tile: CGRect) {
    gradient(CGPath(rect: tile, transform: nil), 0x1F4A63, 0x06141F, in: context)
    func disc(_ center: CGPoint, _ radius: Double) -> CGPath {
        CGPath(ellipseIn: CGRect(x: center.x - radius, y: center.y - radius, width: 2 * radius, height: 2 * radius), transform: nil)
    }
    let centers = [CGPoint(x: 375, y: 621), CGPoint(x: 649, y: 621), CGPoint(x: 512, y: 384)]
    for (index, shades) in [(0x7CFFCF, 0x12B98E), (0x8CEBFF, 0x1C86EA), (0xF4FFFB, 0xA9F0D6)].enumerated() {
        let ring = disc(centers[index], 212).subtracting(disc(centers[index], 108)).subtracting(disc(centers[(index + 1) % 3], 212 + 30))
        gradient(ring, shades.0, shades.1, in: context)
    }
}

try FileManager.default.createDirectory(at: set, withIntermediateDirectories: true)
for points in [16, 32, 128, 256, 512] {
    // Without 16 and 32 at 1x: macOS puts a grey frame around those two, and makes good ones from the others itself.
    for scale in points < 128 ? [2] : [1, 2] {
        let size = points * scale, unit = Double(size) / 1024, margin = (100 * unit).rounded(.down), inner = size - 2 * Int(margin)
        let context = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        let file = set.appending(path: "layers.png"), tile = CGRect(x: margin, y: margin, width: Double(inner), height: Double(inner))
        try run(composer, [folder.appending(path: "AppIcon.icon").path, "--export-image", "--output-file", file.path, "--platform", "macOS", "--rendition", "Default", "--width", "\(inner)", "--height", "\(inner)", "--scale", "1"])
        let layers = NSBitmapImageRep(data: try Data(contentsOf: file))!.cgImage!
        try FileManager.default.removeItem(at: file)
        context.draw(layers, in: tile)
        if size <= 32 {
            // Only the outline of Apple's picture stays.
            context.setBlendMode(.sourceAtop)
            context.scaleBy(x: unit, y: unit)
            drawSmall(in: context, tile: tile.applying(CGAffineTransform(scaleX: 1 / unit, y: 1 / unit)))
        }
        try NSBitmapImageRep(cgImage: context.makeImage()!).representation(using: .png, properties: [:])!.write(to: set.appending(path: "icon_\(points)x\(points)\(scale == 2 ? "@2x" : "").png"))
    }
}
try run(URL(fileURLWithPath: "/usr/bin/iconutil"), ["-c", "icns", set.path, "-o", folder.appending(path: "AppIcon.icns").path])
try FileManager.default.removeItem(at: set)
