import SwiftUI

/// Settings: how Nexus looks and keeps messages, the other computers, updates, keys and first steps.
struct SettingsPages: View {
    let tab: String, arg: String
    var body: some View {
        switch tab {
        case "devices": DevicesSettings()
        case "updates": UpdatesSettings()
        case "keys": KeysSettings()
        case "guide": GuideSettings()
        default: GeneralSettings()
        }
    }
}

/// A settings form of readable width, as in System Settings.
struct SettingsForm<Content: View>: View {
    @ViewBuilder let content: () -> Content
    var body: some View {
        Form(content: content).formStyle(.grouped).frame(maxWidth: 720).frame(maxWidth: .infinity)
    }
}

/// A line of small explanation or news.
struct SettingsNote: View {
    let text: String
    init(_ text: String) { self.text = text }
    var body: some View { Text(text).font(.callout).foregroundStyle(.secondary).textSelection(.enabled).fixedSize(horizontal: false, vertical: true) }
}

/// A switch with a second line that says what it does.
struct SettingsSwitch: View {
    let title: String, hint: String?, value: Bool, change: @MainActor (Bool) -> Void
    init(_ title: String, hint: String? = nil, value: Bool, change: @escaping @MainActor (Bool) -> Void) {
        self.title = title; self.hint = hint; self.value = value; self.change = change
    }
    var body: some View {
        Toggle(isOn: Binding(get: { value }, set: change)) {
            Text(title)
            if let hint { Text(hint) }
        }.toggleStyle(.switch)
    }
}

private let accentSwatches = [("#0088ff", "Blue"), ("#cb30e0", "Purple"), ("#ff2d55", "Pink"), ("#ff8d28", "Orange"), ("#ffcc00", "Yellow"), ("#34c759", "Green"), ("#8e8e93", "Graphite")]

private struct GeneralSettings: View {
    @AppStorage("theme") private var theme = "auto"
    @AppStorage("accent") private var accent = ""
    @Environment(\.self) private var environment

    var body: some View {
        SettingsForm {
            Section("Appearance") {
                Picker("Theme", selection: $theme) {
                    Text("Automatic").tag("auto")
                    Text("Light").tag("light")
                    Text("Dark").tag("dark")
                }.pickerStyle(.segmented)
                LabeledContent("Accent colour") {
                    HStack(spacing: 8) {
                        swatch("", "the Mac's accent colour", Color.accentColor)
                        ForEach(accentSwatches, id: \.0) { hex, name in swatch(hex, name, Color(hex: hex) ?? .gray) }
                        ColorPicker("Another colour", selection: custom, supportsOpacity: false).labelsHidden().help("Another colour")
                    }
                }
            }
            MessageHistorySection()
        }
    }
    private func swatch(_ hex: String, _ name: String, _ color: Color) -> some View {
        Button { accent = hex } label: {
            Circle().fill(color).frame(width: 20, height: 20)
                .overlay {
                    if accent == hex { Image(systemName: "checkmark").font(.caption.bold()).foregroundStyle(.white) }
                    else if hex.isEmpty { Image(systemName: "apple.logo").font(.caption2).foregroundStyle(.white) }
                }
                .padding(2).overlay { if accent == hex { Circle().stroke(Color.primary, lineWidth: 1.5) } }
        }
        .buttonStyle(.plain).help(name).accessibilityLabel("Use " + name).accessibilityAddTraits(accent == hex ? .isSelected : [])
    }
    private var custom: Binding<Color> {
        Binding(get: { Color(hex: accent) ?? .accentColor }, set: { color in
            let parts = color.resolve(in: environment)
            func byte(_ value: Float) -> Int { Int((max(0, min(1, value)) * 255).rounded()) }
            accent = String(format: "#%02x%02x%02x", byte(parts.red), byte(parts.green), byte(parts.blue))
        })
    }
}

private let guideSteps = [("Save your key", "Open Keys and save your TypeSafe key. Nexus connects Codex and Claude by itself."),
                          ("Reconnect your agents", "Start a new Codex or Claude session. Both then find the Nexus tools."),
                          ("Ask in plain words", "Agents pick the right tool: finding files, reading pages, using apps, or asking Jev when a choice is unclear."),
                          ("Check the result", "Say how to know the work is done. A finished call is not proof that the result is right.")]

private struct GuideSettings: View {
    var body: some View {
        SettingsForm {
            Section("Getting started") {
                ForEach(guideSteps.indices, id: \.self) { index in
                    HStack(alignment: .firstTextBaseline, spacing: 12) {
                        Text("\(index + 1)").font(.headline).foregroundStyle(.secondary).monospacedDigit()
                        VStack(alignment: .leading, spacing: 2) {
                            Text(guideSteps[index].0).font(.headline)
                            SettingsNote(guideSteps[index].1)
                        }
                    }.accessibilityElement(children: .combine)
                }
                if let guide = URL(string: "http://10.2.6.112:8080/ssm/shared-computer-use") {
                    Link(destination: guide) { Label("Read the full guide", systemImage: "arrow.up.forward.square") }
                }
            }
        }
    }
}
