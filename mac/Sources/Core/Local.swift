// The Swift tools of macOS 27 make @State a macro whose program only comes with Xcode. Every Mac builds this app with Apple's
// command line tools alone, so views keep their own state in this wrapper around the same storage.
import SwiftUI

@propertyWrapper struct Local<Value>: DynamicProperty {
    private var storage: SwiftUI.State<Value>
    init(wrappedValue: Value) { storage = SwiftUI.State(initialValue: wrappedValue) }
    var wrappedValue: Value { get { storage.wrappedValue } nonmutating set { storage.wrappedValue = newValue } }
    var projectedValue: Binding<Value> { storage.projectedValue }
}
