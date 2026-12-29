// Reads from and requests to the Nexus service on this Mac, and the requests that a separate program answers (keys, updates, repair).
import Foundation

struct NexusError: LocalizedError, Equatable { let errorDescription: String?; init(_ text: String) { errorDescription = text } }

enum API {
    private static let session: URLSession = {
        let settings = URLSessionConfiguration.ephemeral
        settings.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        settings.urlCache = nil
        settings.timeoutIntervalForRequest = 60
        return URLSession(configuration: settings)
    }()

    struct Answer: Sendable { let data: Data?; let tag: String? } // no data: nothing changed since `tag`

    /// One request. The service accepts approvals only from the Nexus app, which it knows by its name.
    static func send(_ path: String, body: JSON? = nil, tag: String? = nil) async throws -> Answer {
        var request = try request(path)
        if let tag { request.setValue(tag, forHTTPHeaderField: "If-None-Match") }
        if let body {
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(body)
        }
        let ready = request
        return try await answer(tag) { try await session.data(for: ready) }
    }
    /// Sends a whole file, which can take long.
    static func upload(_ path: String, file: URL) async throws -> JSON {
        var request = try request(path)
        request.httpMethod = "POST"
        request.timeoutInterval = 3600
        request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        let ready = request
        return try decode(await answer(nil) { try await session.upload(for: ready, fromFile: file) }.data ?? Data())
    }
    private static func request(_ path: String) throws -> URLRequest {
        guard let url = URL(string: Installation.address + path) else { throw NexusError("This address is not valid.") }
        var request = URLRequest(url: url)
        request.setValue("Nexus NexusDesktop/1.0", forHTTPHeaderField: "User-Agent")
        request.setValue("1", forHTTPHeaderField: "X-Nexus")
        return request
    }
    private static func answer(_ tag: String?, _ exchange: @Sendable () async throws -> (Data, URLResponse)) async throws -> Answer {
        let data: Data, response: URLResponse
        do { (data, response) = try await exchange() }
        catch is CancellationError { throw CancellationError() }
        catch let error as URLError where error.code == .cancelled { throw CancellationError() }
        catch { throw NexusError("Nexus is not answering right now.") }
        let reply = response as? HTTPURLResponse, status = reply?.statusCode ?? 0
        if status == 304 { return Answer(data: nil, tag: tag) }
        guard (200..<300).contains(status) else {
            throw NexusError((try? JSONDecoder().decode(JSON.self, from: data))?["error"].string ?? "Request failed")
        }
        return Answer(data: data, tag: reply?.value(forHTTPHeaderField: "ETag"))
    }
    static func get<Value: Decodable>(_ path: String, as type: Value.Type = Value.self) async throws -> Value { try decode(await send(path).data ?? Data()) }
    @discardableResult static func post(_ path: String, _ body: JSON = [:]) async throws -> JSON {
        let data = try await send(path, body: body).data ?? Data()
        return (try? JSONDecoder().decode(JSON.self, from: data)) ?? .null
    }
    static func text(_ path: String) async throws -> String { String(decoding: try await send(path).data ?? Data(), as: UTF8.self) }
    static func decode<Value: Decodable>(_ data: Data) throws -> Value {
        do { return try JSONDecoder().decode(Value.self, from: data) } catch { throw NexusError("Nexus sent an answer this app does not understand.") }
    }
    /// One part of a path or query, such as the name of a computer.
    static func part(_ text: String) -> String { text.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(.init(charactersIn: "-._~"))) ?? text }

    /// Runs mac/host.mjs for one request, as the settings and updates pages need. Keys and tokens go through standard input, never
    /// through an argument. `progress` gets every line that is not the final answer.
    @MainActor static func host(_ request: JSON, progress: @escaping @MainActor (JSON) -> Void = { _ in }) async throws -> JSON {
        if let stand = hostStandIn { return stand(request) }
        var message = request.object
        message["id"] = 1
        let process = Installation.process("mac/host.mjs"), input = Pipe(), output = Pipe(), body = try JSONEncoder().encode(JSON.object(message))
        process.standardInput = input
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        do { try process.run() } catch { throw NexusError("Nexus could not run this action.") }
        try input.fileHandleForWriting.write(contentsOf: body)
        try input.fileHandleForWriting.close()
        var answer: JSON?
        for try await line in output.fileHandleForReading.bytes.lines {
            guard let value = try? JSON(parsing: line) else { continue }
            if value["ok"].bool != nil { answer = value } else { progress(value) }
        }
        guard let answer else { throw NexusError("The Nexus app did not respond.") }
        guard answer["ok"].bool == true else { throw NexusError(answer["message"].string ?? "This did not work.") }
        return answer
    }
    /// Answers in place of the program, for tests with made-up data.
    @MainActor static var hostStandIn: ((JSON) -> JSON)?
}
