import AppKit
import CoreGraphics
import Foundation

final class Grid: NSView {
    override func draw(_ dirtyRect: NSRect) {
        let a = NSColor(srgbRed: 0.13, green: 0.26, blue: 0.36, alpha: 1)
        let b = NSColor(srgbRed: 0.27, green: 0.45, blue: 0.48, alpha: 1)
        a.setFill(); bounds.fill()
        for y in stride(from: 0, to: Int(bounds.height)+48, by: 48) {
            for x in stride(from: (y/48 % 2)*48, to: Int(bounds.width)+48, by: 96) {
                b.setFill(); NSRect(x:x,y:y,width:48,height:48).fill()
            }
        }
        // Keep the windows over a flat, easily distinguished interior. The grid
        // outside remains an independent marker that this desktop is live.
        a.setFill()
        NSRect(x: 40, y:bounds.height-950, width: min(1000, bounds.width-50), height: 930).fill()
    }
}
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let id = NSNumber(value: CGMainDisplayID())
guard let screen = NSScreen.screens.first(where: { $0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber == id }) else { exit(2) }
let panel = NSPanel(contentRect: screen.frame, styleMask:[.borderless,.nonactivatingPanel], backing:.buffered, defer:false)
panel.hidesOnDeactivate = false
panel.hasShadow = false
panel.ignoresMouseEvents = true
panel.collectionBehavior = [.canJoinAllSpaces,.fullScreenAuxiliary,.stationary,.ignoresCycle]
panel.contentView = Grid(frame:NSRect(origin:.zero,size:screen.frame.size))
func show(_ front:Bool) {
    panel.level = NSWindow.Level(rawValue:NSWindow.Level.screenSaver.rawValue+(front ? 800 : -2))
    panel.setFrame(screen.frame, display:true)
    panel.orderFrontRegardless()
    panel.displayIfNeeded()
    FileHandle.standardOutput.write(Data((front ? "front\n" : "back\n").utf8))
}
show(true)
FileHandle.standardInput.readabilityHandler = { handle in
    let input = String(data:handle.availableData, encoding:.utf8)?.trimmingCharacters(in:.whitespacesAndNewlines)
    DispatchQueue.main.async {
        switch input {
        case "back": show(false)
        case "front": show(true)
        default: app.terminate(nil)
        }
    }
}
DispatchQueue.main.asyncAfter(deadline:.now()+55) { app.terminate(nil) }
app.run()
