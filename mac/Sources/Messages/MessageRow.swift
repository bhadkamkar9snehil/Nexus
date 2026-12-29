// One message: incoming at the left, outgoing at the right on the accent tint, GitLab events as quiet single lines.
import SwiftUI

struct MessageRow: View {
    let row: ConversationRow, name: String, saved: Bool
    /// Inside one thread its name need not be repeated on every message.
    let inThread: Bool
    let toggleSaved: () -> Void, trace: () -> Void
    let changed: () async -> Void
    @Local private var copied: String?
    @Local private var hovering = false

    private var message: MailMessage { row.message }
    private var presented: PresentedMessage { row.presented }

    var body: some View {
        if presented.event != nil && !message.outgoing { event }
        else {
            HStack(spacing: 0) {
                if message.outgoing { Spacer(minLength: 40) }
                bubble
                if !message.outgoing { Spacer(minLength: 40) }
            }
        }
    }

    private var bubble: some View {
        content
            .padding(.horizontal, 14).padding(.vertical, 10)
            .frame(minWidth: 280, maxWidth: 720, alignment: .leading)
            .fixedSize(horizontal: false, vertical: true)
            .background(tint, in: RoundedRectangle(cornerRadius: 14))
            .onHover { hovering = $0 }
            .contextMenu { actionItems }
            .help(message.messageId.map { "Message ID: " + $0 } ?? "")
            .accessibilityElement(children: .contain)
            .accessibilityLabel(spoken)
            .layoutPriority(1)
    }
    private var tint: Color { message.outgoing ? Color.accentColor.opacity(0.14) : Color.group }
    private var spoken: String { presented.important ? "Important message" : message.outgoing ? "Your message" : "Message" }

    /// A message that needs attention says so here, unless its delivery or its task result already does.
    @ViewBuilder private var attention: some View {
        if let state = message.consumptionState, state != "processed" {
            StateLabel(state, label: "\(MailWords.state(state)) by agent").help(message.consumptionEvidence ?? "")
        } else if presented.important && message.task == nil && message.result == nil && !(message.outgoing && presented.deliveryIssue) {
            StateLabel(presented.tone == .danger ? "failed" : "uncertain", label: "Important")
        }
    }

    private var content: some View {
        VStack(alignment: .leading, spacing: 6) {
            header
            if presented.event == nil, let title = presented.title, !title.isEmpty { Text(title).font(.headline).textSelection(.enabled) }
            if message.task != nil || message.result != nil { TaskMessageDetails(message: message) }
            MessageContent(message: message, presented: presented).environment(\.richTextHugs, true)
            if message.outgoing && presented.deliveryIssue { DeliveryProblem(message: message, tone: presented.tone, changed: changed) }
        }
    }

    private var author: (name: String, symbol: String) {
        let automated = message.kind == "chat" && (message.hop ?? 0) > 0 || message.fromAgent?.isEmpty == false
        if message.outgoing { return (automated ? "Local agent" : "You", automated ? "sparkle" : "person") }
        return (name, "sparkle")
    }

    private var header: some View {
        HStack(spacing: 8) {
            MessageFlow(spacing: 8) {
                if let profile = message.fromAgent ?? message.senderProfile, !profile.isEmpty {
                    AgentIdentity(profile: profile, runtime: message.result?.runtime).fontWeight(.semibold)
                } else {
                    Label(author.name, systemImage: author.symbol).font(.callout.weight(.semibold)).lineLimit(1)
                }
                let badge = [message.project, message.thread].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
                if !badge.isEmpty && !inThread { Text(badge).lineLimit(1).truncationMode(.middle).frame(maxWidth: 200).fixedSize(horizontal: false, vertical: true).help(badge) }
                if let target = message.targetAgent, !target.isEmpty { Text("To \(target)").lineLimit(1).frame(maxWidth: 200, alignment: .leading) }
                if message.kind == "chat" && (message.hop ?? 0) > 0 { Text("Auto-reply") }
                if message.outgoing && !presented.deliveryIssue && message.deliveryState != nil && message.deliveryState != "delivered" { Text(MailWords.delivery(message)) }
                attention
            }
            Spacer(minLength: 4)
            stamp
        }
        .font(.caption).foregroundStyle(.secondary)
    }

    /// The time, whose tooltip says how far the message came, and the actions.
    private var stamp: some View {
        HStack(spacing: 6) {
            if saved { Image(systemName: "bookmark.fill").foregroundStyle(Color.accentColor).accessibilityLabel("Saved") }
            if let copied { Text(copied) }
            Text(Words.date(message.at).formatted(.dateTime.hour().minute())).monospacedDigit().help(timeHelp)
            Menu { actionItems } label: { Image(systemName: "ellipsis") }
                .menuStyle(.borderlessButton).menuIndicator(.hidden).frame(width: 22)
                .opacity(hovering ? 1 : 0.55).accessibilityLabel("Message actions")
        }
        .fixedSize()
    }
    private var timeHelp: String {
        [Words.time(message.at), message.outgoing && message.deliveryState != nil ? MailWords.delivery(message) : nil, message.consumptionState.map { "\(MailWords.state($0)) by agent" }]
            .compactMap { $0 }.joined(separator: ", ")
    }

    @ViewBuilder private var actionItems: some View {
        Button(saved ? "Remove bookmark" : "Save on this Mac", systemImage: saved ? "bookmark.slash" : "bookmark", action: toggleSaved)
        Button("Copy", systemImage: "doc.on.doc") {
            copied = RichClipboard.copy(message.body) ? "Copied" : "Copy failed"
            Task { try? await Task.sleep(for: .seconds(2)); copied = nil }
        }
        if message.messageId != nil || message.trace != nil || message.task != nil || message.result != nil {
            Button("Trace", systemImage: "point.3.connected.trianglepath.dotted", action: trace)
        }
    }

    private var event: some View {
        HStack(alignment: .top, spacing: 12) {
            MessageContent(message: message, presented: presented).frame(maxWidth: .infinity, alignment: .leading)
            stamp.font(.caption).foregroundStyle(.secondary)
        }
        .padding(.horizontal, 14).padding(.vertical, presented.important ? 10 : 2)
        .background(presented.important ? Color.group : .clear, in: .rect(cornerRadius: 14))
        .onHover { hovering = $0 }
        .contextMenu { actionItems }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(presented.important ? "Important GitLab event" : "GitLab event")
    }
}

/// Puts short facts side by side and on a new line when they no longer fit.
struct MessageFlow: Layout {
    var spacing: CGFloat = 8
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize { arrange(proposal.width ?? .infinity, subviews).size }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (view, frame) in zip(subviews, arrange(bounds.width, subviews).frames) {
            view.place(at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY), proposal: ProposedViewSize(frame.size))
        }
    }
    private func arrange(_ width: CGFloat, _ subviews: Subviews) -> (size: CGSize, frames: [CGRect]) {
        var frames: [CGRect] = [], x: CGFloat = 0, y: CGFloat = 0, line: CGFloat = 0, widest: CGFloat = 0
        for view in subviews {
            var size = view.sizeThatFits(.unspecified)
            if size.width > width { size = view.sizeThatFits(ProposedViewSize(width: width, height: nil)) }
            if x > 0, x + size.width > width { x = 0; y += line + 3; line = 0 }
            frames.append(CGRect(x: x, y: y, width: min(size.width, width), height: size.height))
            x += size.width + spacing; line = max(line, size.height); widest = max(widest, x - spacing)
        }
        return (CGSize(width: min(widest, width), height: y + line), frames)
    }
}
