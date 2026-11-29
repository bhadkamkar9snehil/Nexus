using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using System.Text.Json;

static bool Scope(SyntaxNode n) => n is BaseMethodDeclarationSyntax or LocalFunctionStatementSyntax or AccessorDeclarationSyntax or AnonymousFunctionExpressionSyntax;
static bool Branch(SyntaxNode n) => n.Kind() is SyntaxKind.IfStatement or SyntaxKind.ForStatement or SyntaxKind.ForEachStatement or SyntaxKind.ForEachVariableStatement or SyntaxKind.WhileStatement or SyntaxKind.DoStatement or SyntaxKind.CatchClause or SyntaxKind.ConditionalExpression or SyntaxKind.CaseSwitchLabel or SyntaxKind.CasePatternSwitchLabel or SyntaxKind.SwitchExpressionArm or SyntaxKind.LogicalAndExpression or SyntaxKind.LogicalOrExpression or SyntaxKind.CoalesceExpression or SyntaxKind.CoalesceAssignmentExpression;
var files = JsonSerializer.Deserialize<Dictionary<string,string>>(Console.In.ReadToEnd())!;
var rows = new List<object>();
var errors = new List<string>();
foreach (var (file, source) in files)
{
    var tree = CSharpSyntaxTree.ParseText(source);
    if (tree.GetDiagnostics().Any(d => d.Severity == DiagnosticSeverity.Error)) errors.Add(file);
    foreach (var n in tree.GetRoot().DescendantNodes().Where(Scope))
    {
        string name = n switch {
            MethodDeclarationSyntax m => m.Identifier.Text,
            ConstructorDeclarationSyntax m => m.Identifier.Text,
            LocalFunctionStatementSyntax m => m.Identifier.Text,
            AccessorDeclarationSyntax a => a.Keyword.Text,
            _ => "lambda"
        };
        var span = n.GetLocation().GetLineSpan();
        var cc = 1 + n.DescendantNodes(x => x == n || !Scope(x)).Count(Branch);
        rows.Add(new { file, name, line = span.StartLinePosition.Line + 1, loc = span.EndLinePosition.Line - span.StartLinePosition.Line + 1, cc });
    }
}
Console.WriteLine(JsonSerializer.Serialize(new { scopes = rows, errors }));
