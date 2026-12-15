// Runs the cross-language cases generated from @rolloutlab/core (packages/core/test/sdk-cases.ts in the Rollout Lab
// repo). Every SDK passes the same cases.
import Foundation
import XCTest

@testable import RolloutLab

final class SDKCasesTests: XCTestCase {
    static let cases: JSONValue = {
        let url = Bundle.module.url(forResource: "sdk_cases", withExtension: "json", subdirectory: "Fixtures")!
        return try! JSON.parse(try! Data(contentsOf: url))
    }()

    func testSuiteVersion() {
        XCTAssertEqual(Self.cases["version"], 1)
    }

    func testHash32() {
        let cases = Self.cases["hash"]!.arrayValue!
        XCTAssertFalse(cases.isEmpty)
        for c in cases {
            let input = c["input"]!.stringValue!
            XCTAssertEqual(Double(hash32(input)), c["hash32"]!.doubleValue!, "hash32(\(input.debugDescription))")
        }
    }

    func testBucket() {
        let cases = Self.cases["bucket"]!.arrayValue!
        XCTAssertFalse(cases.isEmpty)
        for c in cases {
            let seed = c["seed"]!.stringValue!, value = c["value"]!.stringValue!
            XCTAssertEqual(bucket(seed: seed, value: value), c["bucket"]!.doubleValue!, "bucket(\(seed), \(value))")
        }
    }

    func testEvaluate() {
        let cases = Self.cases["evaluations"]!.arrayValue!
        XCTAssertGreaterThan(cases.count, 100)
        var failures = 0
        for c in cases {
            let flag = c["flag"]
            let context = c["context"]!.objectValue!.dictionary
            let r = evaluate(flag, context: context, fallback: c["fallback"] ?? .null)
            let actual: JSONValue = [
                "value": r.value, "variation": r.variation.map(JSONValue.string) ?? .null, "reason": r.reason.json,
            ]
            if actual != c["expected"] {
                failures += 1
                XCTFail("\(c["name"]!): expected \(c["expected"]!) got \(actual)")
            }
        }
        XCTAssertEqual(failures, 0)
    }

    func testFixtureMatchesTheMonorepoCopy() throws {
        // In the monorepo the Dart and Swift copies must stay identical (the export ships only this package).
        let here = URL(fileURLWithPath: #filePath)
        let dart = here.deletingLastPathComponent().appendingPathComponent("../../../dart/test/fixtures/sdk_cases.json")
        guard FileManager.default.fileExists(atPath: dart.path) else { throw XCTSkip("not in the monorepo") }
        let mine = Bundle.module.url(forResource: "sdk_cases", withExtension: "json", subdirectory: "Fixtures")!
        XCTAssertEqual(try Data(contentsOf: mine), try Data(contentsOf: dart))
    }
}
