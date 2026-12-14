import Foundation
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers

// Run only when refreshing the checked-in macOS assets. Builds need no Swift toolchain.
let output = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
    .deletingLastPathComponent().appendingPathComponent("src/main/assets")
let input = output.appendingPathComponent("linksense.png")
guard let src = CGImageSourceCreateWithURL(input as CFURL, nil),
      let art = CGImageSourceCreateImageAtIndex(src, 0, nil) else { fatalError("Missing icon") }

func png(_ name: String, _ pixels: Int, draw: (CGContext) -> Void) {
    let ctx = CGContext(
        data: nil, width: pixels, height: pixels, bitsPerComponent: 8,
        bytesPerRow: pixels * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    )!
    ctx.interpolationQuality = .high
    ctx.setShouldAntialias(true)
    draw(ctx)
    let destination = CGImageDestinationCreateWithURL(output.appendingPathComponent(name) as CFURL,
            UTType.png.identifier as CFString, 1, nil)!
    CGImageDestinationAddImage(destination, ctx.makeImage()!, nil)
    precondition(CGImageDestinationFinalize(destination))
}

// Keep the Dock tile on the same system grid as the previous LinkSense icon.
png("macos-icon-1024.png", 1024) { ctx in
    ctx.draw(art, in: CGRect(x: 100, y: 100, width: 824, height: 824))
}

// The menu bar only needs the L silhouette, with 7 pt stem and 6 pt foot.
for scale in [1, 2] {
    png(scale == 1 ? "tray-template.png" : "tray-template@2x.png", 18 * scale) { ctx in
        ctx.scaleBy(x: CGFloat(scale), y: CGFloat(scale))
        let glyph = CGMutablePath()
        glyph.move(to: CGPoint(x: 2, y: 13.5))
        glyph.addArc(center: CGPoint(x: 5.5, y: 13.5), radius: 3.5, startAngle: .pi, endAngle: 0, clockwise: true)
        glyph.addLine(to: CGPoint(x: 9, y: 7))
        glyph.addArc(center: CGPoint(x: 14, y: 4), radius: 3, startAngle: .pi/2, endAngle: -.pi/2, clockwise: true)
        glyph.addArc(center: CGPoint(x: 6, y: 5), radius: 4, startAngle: -.pi/2, endAngle: -.pi, clockwise: true)
        glyph.closeSubpath()
        ctx.addPath(glyph)
        ctx.setFillColor(gray: 0, alpha: 1)
        ctx.fillPath()
    }
}
