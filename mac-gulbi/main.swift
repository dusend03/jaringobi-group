// 굴비 위젯 (GulbiDesk): 노트북 화면에 갖고 싶은 물건을 밧줄에 매달아 두는 맥 위젯.
// - 사진을 끌어다 놓거나 붙여넣으면 맥이 물건만 오려(누끼) 밧줄 끝에 매달아요. (macOS 14 이상, 그 아래는 사진 그대로)
// - 화면 위쪽에 붙어 있어요. 평소엔 아래 10%만 살짝 보이고, 커서를 대면 내려와요. 10분 동안 클릭이 없으면 다시 올라가요.
// - 물건을 잡고 흔들면 진자처럼 흔들려요. 꾹 누른 채 끌면 위젯이 좌우로만 옮겨져요.
// - 커서를 3초 올려 두면 '오늘 절약했어' 버튼이 나오고, 누른 뒤에는 목표까지 게이지만 보여요.
// - 오른쪽 클릭 메뉴: 사진 고르기 · 붙여넣기 · 이름·가격·매일 아낄 금액 · 크기 · 항상 위에 · 자린고비 열기 · 끝내기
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
let yellow = NSColor(calibratedRed: 1, green: 0.953, blue: 0.749, alpha: 1)   // 자린고비 노란색 #fff3bf
func won(_ n: Int) -> String {
    let f = NumberFormatter(); f.numberStyle = .decimal
    return "\(f.string(from: NSNumber(value: n)) ?? "\(n)")원"
}
func todayKey() -> String { let f = DateFormatter(); f.dateFormat = "yyyy-MM-dd"; return f.string(from: Date()) }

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
    var daily: Int { store.object(forKey: "daily") as? Int ?? 3000 }
    var saved: Int { store.integer(forKey: "saved") }
    var doneToday: Bool { store.string(forKey: "lastSaveDay") == todayKey() }
    /// 커서를 3초 올려 두면 '오늘 절약했어' 버튼
    var showAction = false { didSet { if oldValue != showAction { needsDisplay = true } } }
    /// 숨김 상태: 아래 10%만 그려요
    var peek = false { didSet { needsDisplay = true } }

    // 진자: angle(라디안), vel(라디안/초)
    var angle: CGFloat = 0, vel: CGFloat = 0
    var timer: Timer?
    var holding = false, moved = false, lastAngle: CGFloat = 0, lastTime: TimeInterval = 0
    var downX: CGFloat = 0, downScreenX: CGFloat = 0
    var pressTimer: Timer?, moving = false

    var onMenu: (() -> NSMenu)?
    var onClick: (() -> Void)?
    var onMoveStart: (() -> Void)?, onMove: ((CGFloat) -> Void)?, onMoveEnd: (() -> Void)?

    override var isFlipped: Bool { true }
    override init(frame: NSRect) {
        super.init(frame: frame)
        registerForDraggedTypes([.fileURL, .png, .tiff, NSPasteboard.PasteboardType("public.jpeg")])
    }
    required init?(coder: NSCoder) { fatalError() }

    // 위젯 칸: 가로는 흔들려도 사진이 안 잘리게 넉넉히(320), 물건은 가운데 150 폭 안에
    var scale: CGFloat { bounds.height / 230 }
    var peg: NSPoint { NSPoint(x: bounds.midX, y: 10 * scale) }
    var ropeLen: CGFloat { 44 * scale }
    var captionH: CGFloat { 34 * scale }
    var pillRect: CGRect {
        let w = 140 * scale, h = 26 * scale
        return CGRect(x: bounds.midX - w / 2, y: bounds.height - h - 4 * scale, width: w, height: h)
    }
    /// 물건 크기: 사진 비율을 지키며 남은 칸에 맞춰요
    var itemSize: CGSize {
        let maxW = 150 * scale * 0.86, maxH = bounds.height - peg.y - ropeLen - captionH - 14 * scale
        let src = image?.size ?? CGSize(width: 2.6, height: 1)
        let k = min(maxW / src.width, maxH / src.height)
        return CGSize(width: src.width * k, height: src.height * k)
    }

    override func draw(_ dirtyRect: NSRect) {
        guard let ctx = NSGraphicsContext.current?.cgContext else { return }
        ctx.clear(bounds)

        if peek { ctx.clip(to: CGRect(x: 0, y: bounds.height * 0.9, width: bounds.width, height: bounds.height * 0.1)) }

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
        drawPill(ctx)   // 아래 이름표·버튼·게이지는 흔들리지 않아요
        if busy {
            let para = NSMutableParagraphStyle(); para.alignment = .center
            NSAttributedString(string: "물건만 오리는 중…", attributes: [.font: NSFont.boldSystemFont(ofSize: 13 * scale), .foregroundColor: ink, .paragraphStyle: para])
                .draw(in: NSRect(x: 0, y: bounds.midY, width: bounds.width, height: 20))
        }
    }

    /// 아래 이름표: 평소엔 이름, 3초 올려 두면 '오늘 절약했어' 버튼, 한 번 누른 뒤로는 게이지만
    func drawPill(_ ctx: CGContext) {
        let r = pillRect
        let path = CGPath(roundedRect: r, cornerWidth: r.height / 2, cornerHeight: r.height / 2, transform: nil)
        ctx.addPath(path); ctx.setFillColor((showAction ? yellow : NSColor.white).cgColor); ctx.fillPath()
        let gauge = !showAction && saved > 0
        if gauge && price > 0 {
            let k = min(1, CGFloat(saved) / CGFloat(price))
            ctx.saveGState(); ctx.addPath(path); ctx.clip()
            ctx.setFillColor(yellow.cgColor); ctx.fill(CGRect(x: r.minX, y: r.minY, width: r.width * k, height: r.height))
            ctx.restoreGState()
        }
        ctx.addPath(path); ctx.setStrokeColor(ink.cgColor); ctx.setLineWidth(1.6 * scale); ctx.strokePath()
        let text: String
        if showAction { text = "오늘 절약했어" }
        else if gauge { text = price > 0 ? "\(min(100, saved * 100 / price))%" : "\(won(saved)) 모음" }
        else { text = !name.isEmpty ? name : (price > 0 ? won(price) : "내 굴비") }
        let para = NSMutableParagraphStyle(); para.alignment = .center; para.lineBreakMode = .byTruncatingTail
        let fs = 11.5 * scale
        NSAttributedString(string: text, attributes: [.font: NSFont.boldSystemFont(ofSize: fs), .foregroundColor: ink, .paragraphStyle: para])
            .draw(in: NSRect(x: r.minX + 8 * scale, y: r.midY - fs * 0.62, width: r.width - 16 * scale, height: fs * 1.3))
    }

    /// 오늘 절약했어: 매일 아낄 금액만큼 모으고 게이지로 바뀌어요
    func saveToday() {
        let before = saved, after = before + daily
        store.set(after, forKey: "saved"); store.set(todayKey(), forKey: "lastSaveDay")
        showAction = false
        let done = price > 0 && before < price && after >= price
        NSSound(named: done ? "Hero" : "Glass")?.play()
        push(1.6); needsDisplay = true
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
            vel = max(-5, min(5, vel + acc * dt))
            angle = max(-0.7, min(0.7, angle + vel * dt))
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
    override func mouseDown(with e: NSEvent) {
        let p = convert(e.locationInWindow, from: nil)
        onClick?()
        if e.clickCount == 2 { NSWorkspace.shared.open(SITE); return }
        if showAction && pillRect.insetBy(dx: -4, dy: -4).contains(p) { saveToday(); return }
        holding = true; moved = false; moving = false; downX = p.x; downScreenX = NSEvent.mouseLocation.x; lastAngle = angle; wake()
        // 꾹 누르고 있으면(0.35초) 옮기기
        pressTimer?.invalidate()
        pressTimer = Timer.scheduledTimer(withTimeInterval: 0.35, repeats: false) { [weak self] _ in
            guard let self = self, self.holding, !self.moved else { return }
            self.holding = false; self.moving = true
            NSCursor.closedHand.push(); self.onMoveStart?(); self.wake()
        }
    }
    override func mouseDragged(with e: NSEvent) {
        if moving { onMove?(NSEvent.mouseLocation.x - downScreenX); return }
        guard holding else { return }
        let p = convert(e.locationInWindow, from: nil)
        if abs(p.x - downX) > 3 { moved = true }
        guard moved else { return }
        let a = angleFor(p), dt = CGFloat(max(1.0 / 120, CACurrentMediaTime() - lastTime))
        vel = max(-5, min(5, (a - lastAngle) / dt)); lastAngle = a; angle = a
        needsDisplay = true
    }
    override func mouseUp(with e: NSEvent) {
        pressTimer?.invalidate(); pressTimer = nil
        if moving { moving = false; NSCursor.pop(); onMoveEnd?(); return }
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
    // 화면 위로 반쯤 올라가 숨을 수 있게 위치 제한을 풀어요
    override func constrainFrameRect(_ r: NSRect, to screen: NSScreen?) -> NSRect { r }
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

    // 숨김/보임: 평소엔 아래 10%만, 커서를 대면 내려오고, 10분 동안 클릭이 없으면 다시 올라가요
    let idleLimit: TimeInterval = 600
    var shown = true, lastClick = Date(), hoverSince: Date?, moveStartMid: CGFloat = 0
    var scr: NSScreen { panel?.screen ?? NSScreen.main ?? NSScreen.screens[0] }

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
        // 모니터 연결·해상도가 바뀌면 다시 위쪽에 붙여요
        NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main) { [weak self] _ in
            guard let self = self else { return }
            self.panel.setFrame(self.dockFrame(shown: self.shown), display: true)
        }
        view.frame = NSRect(origin: .zero, size: s)
        view.autoresizingMask = [.width, .height]
        view.onMenu = { [unowned self] in self.lastClick = Date(); return self.menu() }
        view.onClick = { [unowned self] in self.lastClick = Date() }
        view.onMoveStart = { [unowned self] in self.moveStartMid = self.panel.frame.midX }
        view.onMove = { [unowned self] dx in
            store.set(self.moveStartMid + dx, forKey: "dockX")
            self.panel.setFrame(self.dockFrame(shown: true), display: true)
        }
        view.onMoveEnd = { [unowned self] in store.set(self.panel.frame.midX, forKey: "dockX"); self.lastClick = Date() }
        panel.contentView = view
        panel.setFrame(dockFrame(shown: true), display: true)
        panel.orderFrontRegardless()
        view.angle = 0.45; view.wake()
        // 처음 켤 땐 잠깐 보여 주고(약 4초) 커서가 없으면 올라가요
        lastClick = Date().addingTimeInterval(-idleLimit + 4)
        Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] _ in self?.checkHover() }
        snapshotIfRequested()
    }

    func frameSize(_ k: CGFloat) -> NSSize { NSSize(width: 320 * k, height: 230 * k) }

    /// 화면 위쪽(메뉴 막대 바로 아래)에 붙인 위치. 가로 위치만 기억해요.
    func dockFrame(shown: Bool) -> NSRect {
        let s = frameSize(size), vf = scr.visibleFrame, half = 75 * size
        var mid = store.object(forKey: "dockX") as? CGFloat ?? (vf.maxX - 120 * size)
        mid = min(max(mid, vf.minX + half), vf.maxX - half)
        let y = shown ? vf.maxY - s.height : vf.maxY - s.height * 0.1
        return NSRect(x: mid - s.width / 2, y: y, width: s.width, height: s.height)
    }

    func setShown(_ v: Bool) {
        guard v != shown else { return }
        shown = v
        if v { view.peek = false; lastClick = Date(); view.angle = 0.3; view.wake() }
        else { view.showAction = false }
        NSAnimationContext.runAnimationGroup({ c in
            c.duration = 0.3
            c.timingFunction = CAMediaTimingFunction(name: .easeOut)
            panel.animator().setFrame(dockFrame(shown: v), display: true)
        }, completionHandler: { [weak self] in
            guard let self = self, !self.shown else { return }
            self.view.peek = true
        })
    }

    /// 0.1초마다 커서 위치를 봐요 (투명한 곳은 클릭이 통과하니 직접 확인)
    func checkHover() {
        let m = NSEvent.mouseLocation, f = panel.frame
        let hot = NSRect(x: f.midX - 75 * size, y: f.minY, width: 150 * size, height: shown ? f.height : f.height * 0.1)
        if !shown {
            if hot.contains(m) { setShown(true) }
            return
        }
        if hot.contains(m) || view.holding || view.moving {
            if hoverSince == nil { hoverSince = Date() }
            if let h = hoverSince, Date().timeIntervalSince(h) >= 3, !view.doneToday { view.showAction = true }
        } else {
            hoverSince = nil; view.showAction = false
            if Date().timeIntervalSince(lastClick) > idleLimit { setShown(false) }
        }
    }

    func menu() -> NSMenu {
        let m = NSMenu()
        @discardableResult func item(_ t: String, _ a: Selector, _ key: String = "") -> NSMenuItem {
            let i = NSMenuItem(title: t, action: a, keyEquivalent: key); i.target = self; m.addItem(i); return i
        }
        item("사진 고르기…", #selector(pickPhoto))
        item("복사한 사진 붙여넣기", #selector(pastePhoto))
        item("기본 사진으로", #selector(resetPhoto))
        item("이름·가격·매일 아낄 금액…", #selector(editInfo))
        item("모은 돈 0원으로…", #selector(resetSaved))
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
        let a = NSAlert(); a.messageText = "굴비 이름·가격·매일 아낄 금액"
        a.informativeText = "'오늘 절약했어'를 누르면 매일 아낄 금액만큼 모여서 가격까지 게이지가 차요."
        a.addButton(withTitle: "저장"); a.addButton(withTitle: "취소")
        let nameF = NSTextField(string: view.name); nameF.placeholderString = "예: 인스탁스 미니 13"
        let priceF = NSTextField(string: view.price > 0 ? "\(view.price)" : ""); priceF.placeholderString = "숫자만"
        let dailyF = NSTextField(string: "\(view.daily)"); dailyF.placeholderString = "숫자만"
        let grid = NSGridView(views: [
            [NSTextField(labelWithString: "이름"), nameF],
            [NSTextField(labelWithString: "가격"), priceF],
            [NSTextField(labelWithString: "매일 아낄 금액"), dailyF],
        ])
        grid.rowSpacing = 8; grid.column(at: 1).width = 170
        grid.frame = NSRect(x: 0, y: 0, width: 280, height: 86)
        a.accessoryView = grid
        a.window.initialFirstResponder = nameF
        guard a.runModal() == .alertFirstButtonReturn else { return }
        store.set(nameF.stringValue.trimmingCharacters(in: .whitespaces), forKey: "name")
        store.set(Int(priceF.stringValue.filter(\.isNumber)) ?? 0, forKey: "price")
        if let d = Int(dailyF.stringValue.filter(\.isNumber)), d > 0 { store.set(d, forKey: "daily") }
        view.needsDisplay = true
    }
    @objc func resetSaved() {
        NSApp.activate(ignoringOtherApps: true)
        let a = NSAlert(); a.messageText = "모은 돈을 0원으로 되돌릴까요?"
        a.informativeText = "지금 \(won(view.saved)) 모였어요."
        a.addButton(withTitle: "되돌리기"); a.addButton(withTitle: "취소")
        guard a.runModal() == .alertFirstButtonReturn else { return }
        store.set(0, forKey: "saved"); store.removeObject(forKey: "lastSaveDay")
        view.needsDisplay = true
    }
    @objc func setSize(_ s: NSMenuItem) {
        guard let k = s.representedObject as? CGFloat else { return }
        store.set(k, forKey: "size")
        panel.setFrame(dockFrame(shown: shown), display: true)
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
