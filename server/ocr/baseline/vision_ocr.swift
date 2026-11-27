import Foundation
import Vision
import AppKit

// 用法: vision_ocr <img.png> [lang1,lang2,...]
// 输出: x_norm,y_norm,w_norm,h_norm <TAB> confidence <TAB> text
let args = CommandLine.arguments
let langs = args.count > 2 ? args[2].split(separator: ",").map(String.init)
                           : ["en-US", "de-DE", "it-IT", "fr-FR", "la"]
guard let img = NSImage(contentsOfFile: args[1]),
      let cg = img.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
    FileHandle.standardError.write("load fail\n".data(using: .utf8)!)
    exit(1)
}
let req = VNRecognizeTextRequest()
req.recognitionLevel = .accurate
req.usesLanguageCorrection = true
req.recognitionLanguages = langs
try VNImageRequestHandler(cgImage: cg, options: [:]).perform([req])
let obs = (req.results ?? []).sorted { a, b in
    let ay = 1 - a.boundingBox.maxY, by = 1 - b.boundingBox.maxY
    if abs(ay - by) > 0.008 { return ay < by }
    return a.boundingBox.minX < b.boundingBox.minX
}
for o in obs {
    guard let c = o.topCandidates(1).first else { continue }
    let bb = o.boundingBox
    print(String(format: "%.4f,%.4f,%.4f,%.4f\t%.2f\t%@",
                 bb.minX, 1 - bb.maxY, bb.width, bb.height, c.confidence, c.string))
}
