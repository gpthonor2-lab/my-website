import AppKit
import Foundation
import Vision

struct TextItem: Codable {
    let text: String
    let confidence: Float
    let x: Double
    let y: Double
    let width: Double
    let height: Double
}

struct LabelItem: Codable {
    let identifier: String
    let confidence: Float
}

struct VisionOutput: Codable {
    let text: [TextItem]
    let faceCount: Int
    let labels: [LabelItem]
}

guard CommandLine.arguments.count > 1 else {
    fputs("Missing image path\n", stderr)
    exit(2)
}

let imageUrl = URL(fileURLWithPath: CommandLine.arguments[1])
guard let image = NSImage(contentsOf: imageUrl),
      let cgImage = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
    fputs("Unable to decode image\n", stderr)
    exit(2)
}

var textItems: [TextItem] = []
var faceCount = 0
var labelItems: [LabelItem] = []

let textRequest = VNRecognizeTextRequest { request, _ in
    let observations = request.results as? [VNRecognizedTextObservation] ?? []
    textItems = observations.compactMap { observation in
        guard let candidate = observation.topCandidates(1).first else { return nil }
        let box = observation.boundingBox
        return TextItem(text: candidate.string, confidence: candidate.confidence,
                        x: box.origin.x, y: box.origin.y,
                        width: box.size.width, height: box.size.height)
    }
}
textRequest.recognitionLevel = .accurate
textRequest.usesLanguageCorrection = true
textRequest.recognitionLanguages = ["zh-Hans", "en-US", "ms-MY"]

let faceRequest = VNDetectFaceRectanglesRequest { request, _ in
    faceCount = (request.results as? [VNFaceObservation] ?? []).count
}

let classifyRequest = VNClassifyImageRequest { request, _ in
    let observations = request.results as? [VNClassificationObservation] ?? []
    labelItems = observations.prefix(12).map { LabelItem(identifier: $0.identifier, confidence: $0.confidence) }
}

do {
    let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
    try handler.perform([textRequest, faceRequest, classifyRequest])
    let output = VisionOutput(text: textItems, faceCount: faceCount, labels: labelItems)
    let data = try JSONEncoder().encode(output)
    print(String(data: data, encoding: .utf8)!)
} catch {
    fputs("Vision error: \(error.localizedDescription)\n", stderr)
    exit(1)
}
