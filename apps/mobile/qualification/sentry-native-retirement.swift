import Foundation

// The test runner appends the production Swift host. Control the WebKit and
// resource callbacks explicitly so no test depends on scheduler timing.
class Exception: Error {
  var code: String { "" }
  var reason: String { "" }
}

class SharedObject {
  func emit(event: String, payload: String) {}
  func sharedObjectDidRelease() {}
}

final class Promise {
  var resolved = 0
  var rejected = 0
  func resolve(_ value: String? = nil) { resolved += 1 }
  func reject(_ error: Error) { rejected += 1 }
}

struct UIApplication {
  enum State { case active }
  static let shared = UIApplication()
  let applicationState = State.active
}

final class WKNavigation {}

final class WKWebView {
  enum World { case page }
  var configuration: WKWebView { self }
  var userContentController: WKWebView { self }
  var navigationDelegate: AnyObject?
  var uiDelegate: AnyObject?
  var url: URL?
  var detached = false
  var blank: WKNavigation?
  var cancellations: [(Result<Any, Error>) -> Void] = []

  func callAsyncJavaScript(_ program: String, arguments: [String: Any], in frame: Any?, in world: World,
                           completionHandler: @escaping (Result<Any, Error>) -> Void) {
    if program.contains("cancelSentry") { cancellations.append(completionHandler) }
  }

  func removeAllScriptMessageHandlers() {}
  func removeFromSuperview() { detached = true }
  func stopLoading() {}
  @discardableResult
  func loadHTMLString(_ html: String, baseURL: URL?) -> WKNavigation? {
    url = URL(string: "about:blank")
    blank = WKNavigation()
    return blank
  }
}

final class TestResources {
  func cancel() {}
  var drained: (() -> Void)?
  func retire(_ callback: @escaping () -> Void) { drained = callback }
}

class TestDocument {
  weak var owner: PaliSentryHost?
  let view = WKWebView()
  let resources = TestResources()
  let ownsForegroundWindow = true

  init(owner: PaliSentryHost, id: String) throws { self.owner = owner }
  func load() throws {}
}

private extension PaliSentryHost {
  var activeDocument: SentryDocument { document! }
}

@main
struct RetirementTests {
  enum Sequence: CaseIterable { case readsFirst, navigationFirst, processExit, exitDuringNavigation }

  // Each fence runs after the callbacks submitted to the main queue so far.
  static func fence() async {
    await withCheckedContinuation { resume in
      DispatchQueue.main.async { resume.resume() }
    }
  }

  @MainActor
  static func main() async throws {
    var failed = false
    for order in Sequence.allCases {
      func check(_ condition: Bool, _ message: String) {
        if !condition {
          failed = true
          print("\(order) \(message)")
        }
      }
      let host = try SentryAdmission.acquire()
      let job = Promise(), disposal = Promise()
      let id = UUID().uuidString.lowercased()
      host.runSentry(id: id, input: #"{"version":1,"kind":"sentry","job":{}}"#, promise: job)
      await fence()
      let document = host.activeDocument
      let view = document.view
      host.receive(#"{"version":1,"id":"\#(id)","type":"ready"}"#)

      // One disposal isolates re-entry via a failed JS call. The other
      // sequences also overlap release, dispose and explicit revocation.
      DispatchQueue.concurrentPerform(iterations: order == .navigationFirst ? 1 : 12) { i in
        if i == 0 { host.dispose(disposal) }
        else if i == 1 { host.sharedObjectDidRelease() }
        else { host.close() }
      }
      await fence()
      for callback in view.cancellations.prefix(3) { callback(.failure(Exception())) }
      await fence()
      check(view.cancellations.count == 1, "expected one cancellation, got \(view.cancellations.count)")
      check(job.rejected == 1 && job.resolved == 0, "request did not reject exactly once")

      func stillHeld(_ stage: String) {
        check(SentryAdmission.owner === host && document.owner === host && !view.detached &&
          disposal.resolved == 0 && disposal.rejected == 0, "released before \(stage)")
      }
      stillHeld("worker acknowledgement")
      check(!document.retiring, "failed cancellation alone retired the worker")
      if order != .processExit {
        host.receive(#"{"version":1,"kind":"sentry","id":"\#(id)","type":"disposed"}"#)
      }
      switch order {
      case .readsFirst:
        document.resources.drained?()
        document.webView(view, didFinish: WKNavigation())
        stillHeld("matching navigation")
        document.webView(view, didFinish: view.blank)
      case .navigationFirst:
        document.webView(view, didFinish: view.blank)
        stillHeld("read drainage")
        document.resources.drained?()
      case .processExit, .exitDuringNavigation:
        document.webViewWebContentProcessDidTerminate(view)
        stillHeld("read drainage after process exit")
        document.resources.drained?()
      }
      await fence()
      check(SentryAdmission.owner == nil && !SentryAdmission.poisoned && document.owner == nil && view.detached &&
        disposal.resolved == 1 && disposal.rejected == 0, "disposal did not complete cleanly")
    }
    if failed { exit(1) }
    print("\(Sequence.allCases.count) retirement sequences passed")
  }
}
