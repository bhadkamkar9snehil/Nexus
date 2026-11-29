$ErrorActionPreference='Stop'
[Console]::InputEncoding=[Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$inputMap=[Console]::In.ReadToEnd() | ConvertFrom-Json
$rows=@(); $parseErrors=@()
foreach($prop in $inputMap.PSObject.Properties){
  $tokens=$null; $errors=$null
  $ast=[System.Management.Automation.Language.Parser]::ParseInput([string]$prop.Value,[ref]$tokens,[ref]$errors)
  if($errors.Count){$parseErrors+= $prop.Name}
  $funcs=@($ast.FindAll({param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst]},$true))
  foreach($s in (@($ast)+$funcs)){
    $dec=@($s.FindAll({param($n) $n -is [System.Management.Automation.Language.IfStatementAst] -or $n -is [System.Management.Automation.Language.LoopStatementAst] -or $n -is [System.Management.Automation.Language.CatchClauseAst] -or $n -is [System.Management.Automation.Language.SwitchStatementAst] -or ($n -is [System.Management.Automation.Language.BinaryExpressionAst] -and $n.Operator -in @('And','Or','Xor'))},$true))
    $cc=1
    foreach($n in $dec){
      $p=$n.Parent; $nested=$false
      while($p -and $p -ne $s){if($p -is [System.Management.Automation.Language.FunctionDefinitionAst]){$nested=$true;break};$p=$p.Parent}
      if($nested){continue}
      if($n -is [System.Management.Automation.Language.IfStatementAst] -or $n -is [System.Management.Automation.Language.SwitchStatementAst]){$cc+=$n.Clauses.Count}else{$cc++}
    }
    $rows += [pscustomobject]@{file=$prop.Name;name=if($s -eq $ast){'<script>'}else{$s.Name};line=$s.Extent.StartLineNumber;loc=$s.Extent.EndLineNumber-$s.Extent.StartLineNumber+1;cc=$cc}
  }
}
@{scopes=@($rows);errors=@($parseErrors)} | ConvertTo-Json -Depth 6 -Compress
