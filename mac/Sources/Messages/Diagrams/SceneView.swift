// Draws a scene, and offers zoom and saving as a picture.
import SwiftUI
import UniformTypeIdentifiers

struct DiagramCanvas: View {
    let scene: DiagramScene, zoom: CGFloat
    var body: some View {
        Canvas { context, _ in
            context.scaleBy(x: zoom, y: zoom)
            for item in scene.items { DiagramPainter.draw(item, in: &context) }
        }
        .frame(width: scene.size.width * zoom, height: scene.size.height * zoom)
        .accessibilityElement().accessibilityLabel(scene.spoken).accessibilityAddTraits(.isImage)
    }
}

/// The picture at the width it has, with its own scrolling only when it does not fit.
struct DiagramViewport: View {
    let scene: DiagramScene
    /// 0: fit the width.
    let zoom: CGFloat
    let fitted: (CGFloat) -> Void
    @Local private var width: CGFloat = 0
    private static let tallest: CGFloat = 420

    var body: some View {
        let fit = width > 0 ? min(1, max(0.35, width / scene.size.width), max(0.35, Self.tallest / scene.size.height)) : 1
        let scale = zoom > 0 ? zoom : fit
        let height = min(scene.size.height * scale, Self.tallest)
        let wide = width > 0 && scene.size.width * scale > width + 0.5, tall = scene.size.height * scale > Self.tallest + 0.5
        Group {
            if wide || tall {
                ScrollView([.horizontal, .vertical]) { DiagramCanvas(scene: scene, zoom: scale) }.defaultScrollAnchor(.topLeading)
            } else {
                DiagramCanvas(scene: scene, zoom: scale).frame(maxWidth: .infinity)
            }
        }
        .frame(height: height)
        .background(GeometryReader { area in Color.clear.onAppear { note(area.size.width, fit) }.onChange(of: area.size.width) { note(area.size.width, fit) } })
    }
    private func note(_ new: CGFloat, _ fit: CGFloat) {
        width = new
        fitted(min(1, max(0.35, new / scene.size.width), max(0.35, Self.tallest / scene.size.height)))
    }
}

/// Zoom out, the current size (click for 100%), zoom in and fit.
struct DiagramZoom: View {
    @Binding var zoom: CGFloat
    let fit: CGFloat
    private var shown: CGFloat { zoom > 0 ? zoom : fit }
    var body: some View {
        HStack(spacing: 4) {
            Button("Zoom out", systemImage: "minus.magnifyingglass") { zoom = max(0.25, shown - 0.25) }.labelStyle(.iconOnly).help("Zoom out")
            Button("\(Int((shown * 100).rounded()))%") { zoom = 1 }.monospacedDigit().help("Actual size").accessibilityLabel("Actual size, now \(Int((shown * 100).rounded())) percent")
            Button("Zoom in", systemImage: "plus.magnifyingglass") { zoom = min(2.5, shown + 0.25) }.labelStyle(.iconOnly).help("Zoom in")
            Button("Fit") { zoom = 0 }.help("Fit to the width")
        }
    }
}

@MainActor enum DiagramExport {
    /// A picture on white, at twice the size, whatever the theme of the Mac.
    static func png(_ scene: DiagramScene) -> Data? {
        let scale = min(2, 6000 / max(scene.size.width, scene.size.height, 1))
        let renderer = ImageRenderer(content: DiagramCanvas(scene: scene, zoom: 1).padding(16).background(.white).environment(\.colorScheme, .light))
        renderer.scale = scale
        guard let image = renderer.cgImage else { return nil }
        return NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])
    }
}
