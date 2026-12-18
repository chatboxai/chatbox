// chatbox-speech: on-device speech recognition for Chatbox on macOS.
//
//   chatbox-speech status [--locale zh-CN]
//   chatbox-speech prepare [--locale zh-CN]       (one JSON progress line per update)
//   chatbox-speech transcribe --file a.wav [--locale zh-CN]
//
// Every command writes JSON lines to stdout. Failures print {"error", "code"} and exit with 1. While transcribing,
// {"partial"} lines carry the text recognized so far, so a failure keeps it.
// Recognition never uses Apple's servers: macOS 26+ uses SpeechTranscriber, older systems use
// SFSpeechRecognizer with requiresOnDeviceRecognition, and anything else reports "unsupported".

import AVFoundation
import Foundation
import Speech

func emit(_ object: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: object) else { return }
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write(Data([0x0A]))
}

struct HelperError: Error {
  let code: String
  let message: String
}

struct Arguments {
  let command: String
  let locale: Locale
  let file: String?

  init(_ raw: [String]) throws {
    guard raw.count > 1 else { throw HelperError(code: "usage", message: "Missing command") }
    command = raw[1]
    var locale = Locale.current
    var file: String?
    var index = 2
    while index < raw.count {
      let value = index + 1 < raw.count ? raw[index + 1] : nil
      switch raw[index] {
      case "--locale":
        if let value { locale = Locale(identifier: value) }
      case "--file":
        file = value
      default:
        throw HelperError(code: "usage", message: "Unknown option \(raw[index])")
      }
      index += 2
    }
    self.locale = locale
    self.file = file
  }
}

// MARK: - SpeechTranscriber (macOS 26+)

#if compiler(>=6.2)
@available(macOS 26.0, *)
enum ModernEngine {
  static func supportedLocale(for locale: Locale) async -> Locale? {
    guard SpeechTranscriber.isAvailable else { return nil }
    return await SpeechTranscriber.supportedLocale(equivalentTo: locale)
  }

  static func status(for locale: Locale) async -> [String: Any]? {
    guard let supported = await supportedLocale(for: locale) else { return nil }
    let installed = await SpeechTranscriber.installedLocales.contains {
      $0.identifier(.bcp47) == supported.identifier(.bcp47)
    }
    return [
      "engine": "speech-transcriber",
      "available": true,
      "locale": supported.identifier(.bcp47),
      "localeSupported": true,
      "assetsInstalled": installed,
    ]
  }

  static func prepare(locale: Locale) async throws {
    let transcriber = SpeechTranscriber(locale: locale, preset: .transcription)
    if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
      let reporter = Task {
        while !Task.isCancelled {
          emit(["progress": request.progress.fractionCompleted])
          try? await Task.sleep(nanoseconds: 500_000_000)
        }
      }
      defer { reporter.cancel() }
      try await request.downloadAndInstall()
    }
    emit(["progress": 1.0, "done": true])
  }

  static func transcribe(file: URL, locale: Locale) async throws -> String {
    let transcriber = SpeechTranscriber(locale: locale, preset: .transcription)
    let analyzer = SpeechAnalyzer(modules: [transcriber])
    let audioFile = try AVAudioFile(forReading: file)
    async let text = transcriber.results.reduce(into: "") { text, result in
      text += String(result.text.characters)
      emit(["partial": text])
    }
    if let lastSample = try await analyzer.analyzeSequence(from: audioFile) {
      try await analyzer.finalizeAndFinish(through: lastSample)
    } else {
      await analyzer.cancelAndFinishNow()
    }
    return try await text
  }
}
#endif

// MARK: - SFSpeechRecognizer on-device mode

enum LegacyEngine {
  static func recognizer(for locale: Locale) -> SFSpeechRecognizer? {
    guard let recognizer = SFSpeechRecognizer(locale: locale), recognizer.supportsOnDeviceRecognition else {
      return nil
    }
    return recognizer
  }

  static func status(for locale: Locale) -> [String: Any]? {
    guard let recognizer = recognizer(for: locale) else { return nil }
    return [
      "engine": "sf-speech-recognizer",
      "available": recognizer.isAvailable,
      "locale": recognizer.locale.identifier,
      "localeSupported": true,
      "assetsInstalled": true,
    ]
  }

  static func authorize() async -> SFSpeechRecognizerAuthorizationStatus {
    let current = SFSpeechRecognizer.authorizationStatus()
    guard current == .notDetermined else { return current }
    return await withCheckedContinuation { continuation in
      SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0) }
    }
  }

  static func transcribe(file: URL, recognizer: SFSpeechRecognizer) async throws -> String {
    guard await authorize() == .authorized else {
      throw HelperError(code: "permission-denied", message: "Speech recognition permission is not granted")
    }
    let request = SFSpeechURLRecognitionRequest(url: file)
    request.requiresOnDeviceRecognition = true
    request.shouldReportPartialResults = true
    // Serial, so partial and final results arrive in order, one at a time.
    let queue = OperationQueue()
    queue.maxConcurrentOperationCount = 1
    recognizer.queue = queue
    return try await withCheckedThrowingContinuation { continuation in
      var finished = false
      recognizer.recognitionTask(with: request) { result, error in
        guard !finished else { return }
        if let result, result.isFinal {
          finished = true
          continuation.resume(returning: result.bestTranscription.formattedString)
        } else if let error {
          finished = true
          // 1110: no speech was detected in the recording.
          if (error as NSError).code == 1110 {
            continuation.resume(returning: "")
          } else {
            continuation.resume(throwing: error)
          }
        } else if let result {
          emit(["partial": result.bestTranscription.formattedString])
        }
      }
    }
  }
}

// MARK: - Commands

func status(locale: Locale) async -> [String: Any] {
  #if compiler(>=6.2)
  if #available(macOS 26.0, *), let modern = await ModernEngine.status(for: locale) {
    return modern
  }
  #endif
  if let legacy = LegacyEngine.status(for: locale) {
    return legacy
  }
  return ["engine": NSNull(), "available": false, "localeSupported": false, "assetsInstalled": false]
}

func prepare(locale: Locale) async throws {
  #if compiler(>=6.2)
  if #available(macOS 26.0, *), let supported = await ModernEngine.supportedLocale(for: locale) {
    try await ModernEngine.prepare(locale: supported)
    return
  }
  #endif
  guard LegacyEngine.recognizer(for: locale) != nil else {
    throw HelperError(code: "unsupported", message: "On-device recognition is not available for this language")
  }
  emit(["progress": 1.0, "done": true])
}

func transcribe(file: URL, locale: Locale) async throws -> String {
  #if compiler(>=6.2)
  if #available(macOS 26.0, *), let supported = await ModernEngine.supportedLocale(for: locale) {
    return try await ModernEngine.transcribe(file: file, locale: supported)
  }
  #endif
  guard let recognizer = LegacyEngine.recognizer(for: locale) else {
    throw HelperError(code: "unsupported", message: "On-device recognition is not available for this language")
  }
  return try await LegacyEngine.transcribe(file: file, recognizer: recognizer)
}

@main
struct ChatboxSpeech {
  static func main() async {
    do {
      let arguments = try Arguments(CommandLine.arguments)
      switch arguments.command {
      case "status":
        emit(await status(locale: arguments.locale))
      case "prepare":
        try await prepare(locale: arguments.locale)
      case "transcribe":
        guard let file = arguments.file else { throw HelperError(code: "usage", message: "Missing --file") }
        let text = try await transcribe(file: URL(fileURLWithPath: file), locale: arguments.locale)
        emit(["text": text.trimmingCharacters(in: .whitespacesAndNewlines)])
      default:
        throw HelperError(code: "usage", message: "Unknown command \(arguments.command)")
      }
    } catch let error as HelperError {
      emit(["error": error.message, "code": error.code])
      exit(1)
    } catch {
      emit(["error": error.localizedDescription, "code": "failed"])
      exit(1)
    }
  }
}
