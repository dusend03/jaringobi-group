// 굴비 위젯 (GulbiDesk): 노트북 화면에 갖고 싶은 물건을 밧줄에 매달아 두는 맥 위젯.
// - 사진을 끌어다 놓거나 붙여넣으면 맥이 물건만 오려(누끼) 밧줄 끝에 매달아요. (macOS 14 이상, 그 아래는 사진 그대로)
// - 물건을 잡고 흔들면 진자처럼 흔들려요. 위쪽 못이나 아래 글씨를 잡고 끌면 위젯이 옮겨져요.
// - 오른쪽 클릭 메뉴: 사진 고르기 · 붙여넣기 · 이름·가격 · 크기 · 항상 위에 · 자린고비 열기 · 끝내기
import Cocoa
import Vision
import CoreImage
import UniformTypeIdentifiers
import QuartzCore

let SITE = URL(string: "https://jaringobi-group.vercel.app")!
let store = UserDefaults.standard
let supportDir: URL = {
    let u = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("GulbiDesk", isDirectory: true)
    try? FileManager.default.createDirectory(at: u, withIntermediateDirectories: true)
    return u
}()
let itemFile = supportDir.appendingPathComponent("item.png")
let ink = NSColor(calibratedWhite: 0.07, alpha: 1)

// MARK: - 누끼: 사진에서 물건만 오려 내기

func cutout(_ cg: CGImage) -> CGImage? {
    if #available(macOS 14.0, *) {
        let req = VNGenerateForegroundInstanceMaskRequest()
        let handler = VNImageRequestHandler(cgImage: cg, options: [:])
        do {
            try handler.perform([req])
            guard let obs = req.results?.first, !obs.allInstances.isEmpty else { return nil }
            let buf = try obs.generateMaskedImage(ofInstances: obs.allInstances, from: handler, croppedToInstancesExtent: true)
            let ci = CIImage(cvPixelBuffer: buf)
            return CIContext().createCGImage(ci, from: ci.extent)
        } catch { return nil }
    }
    return nil
}

/// 긴 쪽이 max 픽셀이 넘지 않게 줄여요 (투명 배경 유지)
func shrink(_ cg: CGImage, max: CGFloat = 900) -> CGImage {
    let w = CGFloat(cg.width), h = CGFloat(cg.height), k = min(1, max / Swift.max(w, h))
    if k >= 1 { return cg }
    let nw = Int(w * k), nh = Int(h * k)
    guard let ctx = CGContext(data: nil, width: nw, height: nh, bitsPerComponent: 8, bytesPerRow: 0,
                              space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return cg }
    ctx.interpolationQuality = .high
    ctx.draw(cg, in: CGRect(x: 0, y: 0, width: nw, height: nh))
    return ctx.makeImage() ?? cg
}

// MARK: - 매달린 물건 화면

final class HangView: NSView {
    var image: NSImage? = HangView.savedOrDefault()
    /// 내가 매단 사진이 없으면 기본 물건(인스탁스 미니 13 핑크)을 매달아요
    static func savedOrDefault() -> NSImage? {
        NSImage(contentsOf: itemFile) ?? Bundle.main.url(forResource: "default-item", withExtension: "png").flatMap { NSImage(contentsOf: $0) }
    }
    var name: String { store.string(forKey: "name") ?? "" }
    var price: Int { store.integer(forKey: "price") }
    var busy = false { didSet { needsDisplay = true } }

    // 진자: angle(라디안), vel(라디안/초)
    var angle: CGFloat = 0, vel: CGFloat = 0
    var timer: Timer?
    var holding = false, moved = false, lastAngle: CGFloat = 0, lastTime: TimeInterval = 0
    var downX: CGFloat = 0

    var onMenu: (() -> NSMenu)?

    override var isFlipped: Bool { true }
    override init(frame: NSRect) {
        super.init(frame: frame)
        registerForDraggedTypes([.fileURL, .png, .tiff, NSPasteboard.PasteboardType("public.jpeg")])
    }
    required init?(coder: NSCoder) { fatalError() }

    var scale: CGFloat { bounds.width / 150 }
    var peg: NSPoint { NSPoint(x: bounds.midX, y: 10 * scale) }
    var ropeLen: CGFloat { 44 * scale }
    var captionH: CGFloat { (name.isEmpty && price == 0) ? 0 : 34 * scale }
    /// 물건 크기: 사진 비율을 지키며 남은 칸에 맞춰요
    var itemSize: CGSize {
        let maxW = bounds.width * 0.86, maxH = bounds.height - peg.y - ropeLen - captionH - 14 * scale
        let src = image?.size ?? CGSize(width: 2.6, height: 1)
        let k = min(maxW / src.width, maxH / src.height)
        return CGSize(width: src.width * k, height: src.height * k)
    }

    override func draw(_ dirtyRect: NSRect) {
        guard let ctx = NSGraphicsContext.current?.cgContext else { return }
        ctx.clear(bounds)

        // 아래 글씨는 흔들리지 않아요
        if captionH > 0 {
            let para = NSMutableParagraphStyle(); para.alignment = .center; para.lineBreakMode = .byTruncatingTail
            let top = bounds.height - captionH + 4 * scale
            if !name.isEmpty {
                NSAttributedString(string: name, attributes: [.font: NSFont.boldSystemFont(ofSize: 11 * scale), .foregroundColor: ink, .paragraphStyle: para])
                    .draw(in: NSRect(x: 4, y: top, width: bounds.width - 8, height: 15 * scale))
            }
            if price > 0 {
                let f = NumberFormatter(); f.numberStyle = .decimal
                NSAttributedString(string: "\(f.string(from: NSNumber(value: price)) ?? "\(price)")원", attributes: [.font: NSFont.systemFont(ofSize: 10 * scale), .foregroundColor: NSColor(calibratedWhite: 0.35, alpha: 1), .paragraphStyle: para])
                    .draw(in: NSRect(x: 4, y: top + (name.isEmpty ? 0 : 15 * scale), width: bounds.width - 8, height: 14 * scale))
            }
        }

        // 못을 중심으로 밧줄과 물건이 함께 흔들려요
        ctx.saveGState()
        ctx.translateBy(x: peg.x, y: peg.y)
        ctx.rotate(by: angle)
        drawRope(ctx)
        let s = itemSize
        let rect = CGRect(x: -s.width / 2, y: ropeLen - 3 * scale, width: s.width, height: s.height)
        NSGraphicsContext.saveGraphicsState()
        let sh = NSShadow(); sh.shadowColor = NSColor(calibratedWhite: 0, alpha: 0.28); sh.shadowBlurRadius = 8 * scale
        sh.shadowOffset = NSSize(width: 0, height: -3 * scale); sh.set()
        if let img = image {
            img.draw(in: rect, from: .zero, operation: .sourceOver, fraction: busy ? 0.4 : 1, respectFlipped: true, hints: nil)
        } else {
            drawFish(in: rect)
        }
        NSGraphicsContext.restoreGraphicsState()
        ctx.restoreGState()

        drawPeg(ctx)
        if busy {
            let para = NSMutableParagraphStyle(); para.alignment = .center
            NSAttributedString(string: "물건만 오리는 중…", attributes: [.font: NSFont.boldSystemFont(ofSize: 13 * scale), .foregroundColor: ink, .paragraphStyle: para])
                .draw(in: NSRect(x: 0, y: bounds.midY, width: bounds.width, height: 20))
        }
    }

    /// 자린고비 앱과 같은 줄무늬 밧줄
    func drawRope(_ ctx: CGContext) {
        let w = 7 * scale, len = ropeLen
        let path = CGPath(roundedRect: CGRect(x: -w / 2, y: 0, width: w, height: len), cornerWidth: w / 2, cornerHeight: w / 2, transform: nil)
        ctx.saveGState()
        ctx.addPath(path); ctx.setFillColor(NSColor.white.cgColor); ctx.fillPath()
        ctx.addPath(path); ctx.clip()
        ctx.setStrokeColor(ink.cgColor); ctx.setLineWidth(2.2 * scale)
        var y = -w
        while y < len + w { ctx.move(to: CGPoint(x: -w, y: y)); ctx.addLine(to: CGPoint(x: w, y: y + w * 1.1)); y += 6 * scale }
        ctx.strokePath()
        ctx.restoreGState()
        ctx.addPath(path); ctx.setStrokeColor(ink.cgColor); ctx.setLineWidth(1.3 * scale); ctx.strokePath()
    }

    func drawPeg(_ ctx: CGContext) {
        let r = 6 * scale
        let c = CGRect(x: peg.x - r, y: peg.y - r, width: r * 2, height: r * 2)
        ctx.setFillColor(NSColor.white.cgColor); ctx.fillEllipse(in: c)
        ctx.setStrokeColor(ink.cgColor); ctx.setLineWidth(2 * scale); ctx.strokeEllipse(in: c)
        ctx.setFillColor(ink.cgColor); ctx.fillEllipse(in: c.insetBy(dx: r * 0.6, dy: r * 0.6))
    }

    /// 사진이 없을 땐 굴비(물고기)를 매달아요
    func drawFish(in r: CGRect) {
        let body = NSBezierPath()
        let bx = r.minX + r.width * 0.04, bw = r.width * 0.74, cy = r.midY, bh = min(r.height, r.width * 0.36)
        body.move(to: NSPoint(x: bx, y: cy))
        body.curve(to: NSPoint(x: bx + bw, y: cy), controlPoint1: NSPoint(x: bx + bw * 0.25, y: cy - bh * 0.75), controlPoint2: NSPoint(x: bx + bw * 0.8, y: cy - bh * 0.6))
        body.curve(to: NSPoint(x: bx, y: cy), controlPoint1: NSPoint(x: bx + bw * 0.8, y: cy + bh * 0.6), controlPoint2: NSPoint(x: bx + bw * 0.25, y: cy + bh * 0.75))
        let tail = NSBezierPath()
        tail.move(to: NSPoint(x: bx + bw, y: cy))
        tail.line(to: NSPoint(x: r.maxX - r.width * 0.02, y: cy - bh * 0.42))
        tail.curve(to: NSPoint(x: r.maxX - r.width * 0.02, y: cy + bh * 0.42), controlPoint1: NSPoint(x: r.maxX - r.width * 0.1, y: cy - bh * 0.1), controlPoint2: NSPoint(x: r.maxX - r.width * 0.1, y: cy + bh * 0.1))
        tail.close()
        NSColor.white.setFill(); body.fill(); tail.fill()
        ink.setStroke()
        for p in [body, tail] { p.lineWidth = 3 * scale; p.lineJoinStyle = .round; p.stroke() }
        for k in 1...4 {
            let x = bx + bw * (0.3 + CGFloat(k) * 0.13)
            let rib = NSBezierPath(); rib.move(to: NSPoint(x: x - 4 * scale, y: cy - bh * 0.32))
            rib.curve(to: NSPoint(x: x - 4 * scale, y: cy + bh * 0.32), controlPoint1: NSPoint(x: x + 6 * scale, y: cy - bh * 0.1), controlPoint2: NSPoint(x: x + 6 * scale, y: cy + bh * 0.1))
            rib.lineWidth = 2.6 * scale; rib.stroke()
        }
        let eye = NSBezierPath(ovalIn: NSRect(x: bx + bw * 0.16, y: cy - bh * 0.2, width: 7 * scale, height: 7 * scale))
        eye.lineWidth = 2 * scale; eye.stroke()
    }

    // MARK: 흔들기

    func wake() {
        guard timer == nil else { return }
        lastTime = CACurrentMediaTime()
        timer = Timer.scheduledTimer(withTimeInterval: 1.0 / 60, repeats: true) { [weak self] _ in self?.tick() }
    }
    func tick() {
        let now = CACurrentMediaTime(), dt = CGFloat(min(0.05, now - lastTime)); lastTime = now
        if !holding {
            let acc = -16 * sin(angle) - 1.1 * vel        // 중력 + 공기 저항
            vel = max(-6, min(6, vel + acc * dt))
            angle = max(-0.9, min(0.9, angle + vel * dt))
            if abs(angle) < 0.0015 && abs(vel) < 0.01 { angle = 0; vel = 0; timer?.invalidate(); timer = nil }
        }
        needsDisplay = true
    }
    func push(_ v: CGFloat) { vel += v; wake() }

    /// 손가락 위치로 각도 계산 (못 기준)
    func angleFor(_ p: NSPoint) -> CGFloat {
        let dx = p.x - peg.x, dy = max(8, p.y - peg.y)
        return max(-0.7, min(0.7, atan2(-dx, dy)))
    }
    func inMoveZone(_ p: NSPoint) -> Bool { p.y < peg.y + 12 * scale || (captionH > 0 && p.y > bounds.height - captionH) }

    override func mouseDown(with e: NSEvent) {
        let p = convert(e.locationInWindow, from: nil)
        if e.clickCount == 2 { NSWorkspace.shared.open(SITE); return }
        if inMoveZone(p) || e.modifierFlags.contains(.command) { window?.performDrag(with: e); return }
        holding = true; moved = false; downX = p.x; lastAngle = angle; wake()
    }
    override func mouseDragged(with e: NSEvent) {
        guard holding else { return }
        let p = convert(e.locationInWindow, from: nil)
        if abs(p.x - downX) > 3 { moved = true }
        guard moved else { return }
        let a = angleFor(p), dt = CGFloat(max(1.0 / 120, CACurrentMediaTime() - lastTime))
        vel = max(-6, min(6, (a - lastAngle) / dt)); lastAngle = a; angle = a
        needsDisplay = true
    }
    override func mouseUp(with e: NSEvent) {
        guard holding else { return }
        holding = false
        if !moved { push(downX > peg.x ? 2.2 : -2.2) }   // 톡 치면 반대쪽으로 흔들
        wake()
    }
    override func menu(for event: NSEvent) -> NSMenu? { onMenu?() }

    // MARK: 끌어다 놓기

    override func draggingEntered(_ s: NSDraggingInfo) -> NSDragOperation { NSImage.canInit(with: s.draggingPasteboard) ? .copy : [] }
    override func performDragOperation(_ s: NSDraggingInfo) -> Bool {
        guard let img = NSImage(pasteboard: s.draggingPasteboard) else { return false }
        setItem(img); return true
    }

    /// 새 사진: 물건만 오려서 저장하고 매달아요
    func setItem(_ img: NSImage) {
        guard let cg = img.cgImage(forProposedRect: nil, context: nil, hints: nil) else { return }
        busy = true
        DispatchQueue.global(qos: .userInitiated).async {
            let cut = shrink(cutout(cg) ?? cg)
            let rep = NSBitmapImageRep(cgImage: cut)
            try? rep.representation(using: .png, properties: [:])?.write(to: itemFile)
            let out = NSImage(cgImage: cut, size: NSSize(width: cut.width, height: cut.height))
            DispatchQueue.main.async {
                self.image = out; self.busy = false
                self.angle = 0.5; self.vel = 0; self.wake()   // 새로 매달면 한 번 흔들려요
            }
        }
    }
}

// MARK: - 앱

final class Panel: NSPanel {
    override var canBecomeKey: Bool { true }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    var panel: Panel!
    let view = HangView(frame: .zero)
    let sizes: [(String, CGFloat)] = [("작게", 0.75), ("보통", 1), ("크게", 1.35)]
    var size: CGFloat { store.object(forKey: "size") as? CGFloat ?? 1 }
    // 이전 버전의 "pinned" 값은 무시하고 기본을 '항상 위'로 다시 시작
    var pinned: Bool { store.object(forKey: "pinnedTop") as? Bool ?? true }
    // 다른 '항상 위' 창(메모장 등)보다도 앞에 오도록 floating보다 높은 단계
    var topLevel: NSWindow.Level { pinned ? .statusBar : .normal }

    func applicationDidFinishLaunching(_ n: Notification) {
        let s = frameSize(size)
        panel = Panel(contentRect: NSRect(origin: .zero, size: s), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.isOpaque = false; panel.backgroundColor = .clear; panel.hasShadow = false
        panel.hidesOnDeactivate = false; panel.isFloatingPanel = true
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        panel.level = topLevel
        // 다른 앱으로 옮겨 갈 때마다 다시 맨 앞으로
        NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main) { [weak self] _ in
            guard let self = self, self.pinned else { return }
            self.panel.level = self.topLevel; self.panel.orderFrontRegardless()
        }
        view.frame = NSRect(origin: .zero, size: s)
        view.autoresizingMask = [.width, .height]
        view.onMenu = { [unowned self] in self.menu() }
        panel.contentView = view
        panel.setFrameAutosaveName("GulbiDesk")
        if !panel.setFrameUsingName("GulbiDesk"), let scr = NSScreen.main?.visibleFrame {
            panel.setFrameOrigin(NSPoint(x: scr.maxX - s.width - 40, y: scr.maxY - s.height - 10))
        }
        panel.setContentSize(s)
        panel.orderFrontRegardless()
        view.angle = 0.45; view.wake()
        snapshotIfRequested()
    }

    func frameSize(_ k: CGFloat) -> NSSize { NSSize(width: 150 * k, height: 230 * k) }

    func menu() -> NSMenu {
        let m = NSMenu()
        @discardableResult func item(_ t: String, _ a: Selector, _ key: String = "") -> NSMenuItem {
            let i = NSMenuItem(title: t, action: a, keyEquivalent: key); i.target = self; m.addItem(i); return i
        }
        item("사진 고르기…", #selector(pickPhoto))
        item("복사한 사진 붙여넣기", #selector(pastePhoto))
        item("기본 사진으로", #selector(resetPhoto))
        item("이름·가격 적기…", #selector(editInfo))
        m.addItem(.separator())
        for (t, k) in sizes { let i = item("크기: \(t)", #selector(setSize(_:))); i.representedObject = k; i.state = abs(k - size) < 0.01 ? .on : .off }
        item("항상 위에 두기", #selector(togglePin)).state = pinned ? .on : .off
        m.addItem(.separator())
        item("자린고비 열기", #selector(openSite))
        item("끝내기", #selector(quit))
        return m
    }

    @objc func pickPhoto() {
        NSApp.activate(ignoringOtherApps: true)
        let p = NSOpenPanel(); p.allowedContentTypes = [.image]; p.allowsMultipleSelection = false
        p.message = "매달 물건 사진을 골라 주세요. 물건만 오려서 매달아요."
        if p.runModal() == .OK, let u = p.url, let img = NSImage(contentsOf: u) { view.setItem(img) }
    }
    @objc func pastePhoto() {
        if let img = NSImage(pasteboard: NSPasteboard.general) { view.setItem(img) }
        else { NSSound.beep() }
    }
    @objc func resetPhoto() {
        try? FileManager.default.removeItem(at: itemFile)
        view.image = HangView.savedOrDefault(); view.angle = 0.5; view.wake()
    }
    @objc func editInfo() {
        NSApp.activate(ignoringOtherApps: true)
        let a = NSAlert(); a.messageText = "굴비 이름과 가격"; a.informativeText = "위젯 아래에 작게 보여요. 비워 두면 안 보여요."
        a.addButton(withTitle: "저장"); a.addButton(withTitle: "취소")
        let nameF = NSTextField(string: view.name); nameF.placeholderString = "예: 에어팟 맥스 2"
        let priceF = NSTextField(string: view.price > 0 ? "\(view.price)" : ""); priceF.placeholderString = "가격 (숫자만)"
        let stack = NSStackView(views: [nameF, priceF]); stack.orientation = .vertical; stack.spacing = 8
        stack.frame = NSRect(x: 0, y: 0, width: 240, height: 56)
        a.accessoryView = stack
        a.window.initialFirstResponder = nameF
        guard a.runModal() == .alertFirstButtonReturn else { return }
        store.set(nameF.stringValue.trimmingCharacters(in: .whitespaces), forKey: "name")
        store.set(Int(priceF.stringValue.filter(\.isNumber)) ?? 0, forKey: "price")
        view.needsDisplay = true
    }
    @objc func setSize(_ s: NSMenuItem) {
        guard let k = s.representedObject as? CGFloat else { return }
        store.set(k, forKey: "size")
        let f = panel.frame, n = frameSize(k)
        // 위쪽 가운데(못 자리)를 그대로 두고 크기만 바꿔요
        panel.setFrame(NSRect(x: f.midX - n.width / 2, y: f.maxY - n.height, width: n.width, height: n.height), display: true)
        view.needsDisplay = true
    }
    @objc func togglePin() { store.set(!pinned, forKey: "pinnedTop"); panel.level = topLevel; panel.orderFrontRegardless() }
    @objc func openSite() { NSWorkspace.shared.open(SITE) }
    @objc func quit() { NSApp.terminate(nil) }

    /// 확인용: `--snapshot 경로` 로 실행하면 위젯을 PNG 로 저장하고 끝낸다
    func snapshotIfRequested() {
        let args = CommandLine.arguments
        guard let i = args.firstIndex(of: "--snapshot"), i + 1 < args.count else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) {
            guard let rep = self.view.bitmapImageRepForCachingDisplay(in: self.view.bounds) else { exit(1) }
            self.view.cacheDisplay(in: self.view.bounds, to: rep)
            try? rep.representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: args[i + 1]))
            exit(0)
        }
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.accessory)
app.run()
