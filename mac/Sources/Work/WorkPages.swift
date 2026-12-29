// Work: tasks, workflows and the commands agents started. Native form of monitor-ui/work.tsx.
import SwiftUI

struct WorkPages: View {
    let tab: String, arg: String
    var body: some View {
        switch tab {
        case "workflows": WorkflowsPage(arg: arg)
        case "commands": CommandsPage()
        default: if arg == "new" { NewTaskPage() } else { WorkboardPage(task: arg) }
        }
    }
}
