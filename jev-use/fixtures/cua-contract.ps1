# Test window for cua-contract.ts. It opens without taking focus and closes itself after two minutes.
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -ReferencedAssemblies System.Windows.Forms -TypeDefinition 'public class QuietForm : System.Windows.Forms.Form { protected override bool ShowWithoutActivation { get { return true; } } }'
$form = New-Object QuietForm
$form.Text = $args[0]; $form.Width = 420; $form.Height = 220
$name = New-Object Windows.Forms.TextBox; $name.AccessibleName = 'Name'; $name.SetBounds(20, 20, 200, 22)
$result = New-Object Windows.Forms.Label; $result.Text = 'Waiting'; $result.SetBounds(20, 100, 360, 22)
$save = New-Object Windows.Forms.Button; $save.Text = 'Save'; $save.SetBounds(20, 55, 90, 30)
$save.Add_Click({ $result.Text = 'Saved ' + $name.Text })
$form.Controls.AddRange(@($name, $save, $result))
$timer = New-Object Windows.Forms.Timer; $timer.Interval = 120000; $timer.Add_Tick({ $form.Close() }); $timer.Start()
[Windows.Forms.Application]::Run($form)
