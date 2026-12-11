# carregar-script-mgba.ps1 — carrega um script Lua no mGBA (Qt) sem ninguém no teclado.
#
# O mGBA 0.10.5 não tem opção de linha de comando para script. O caminho que
# existe é a janela: Tools > Scripting... abre a janela "Scripting"; nela,
# File > Load script... abre um diálogo de arquivo onde se digita o caminho.
#
# Como a posição de "Scripting..." no menu Tools não é conhecida, o script tenta
# N = 1..10 setas para baixo e VERIFICA se apareceu uma janela com título
# "Scripting" (ou "Scripting" dentro). O que abrir por engano é fechado com Esc.
# Nada aqui é destrutivo: os itens do menu Tools são todos janelas de consulta.
#
#   powershell -File rom/carregar-script-mgba.ps1 -Alvo 47356 -Script "C:\...\mapear-auto.lua"
param(
  [Parameter(Mandatory=$true)][int]$Alvo,
  [Parameter(Mandatory=$true)][string]$Script,
  [string]$Marcador = "C:\Users\estud\Desktop\teste\mgba-sandbox\fotos\carregado.txt"
)
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName Microsoft.VisualBasic
Add-Type @"
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public class Jan {
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  public static List<string> Titulos(uint pid, List<IntPtr> handles) {
    var out_ = new List<string>();
    EnumWindows((h, l) => {
      uint p; GetWindowThreadProcessId(h, out p);
      if (p != pid || !IsWindowVisible(h)) return true;
      var sb = new StringBuilder(256); GetWindowText(h, sb, 256);
      if (sb.Length > 0) { out_.Add(sb.ToString()); handles.Add(h); }
      return true;
    }, IntPtr.Zero);
    return out_;
  }
}
"@
function Janelas([int]$p) {
  $hs = New-Object 'System.Collections.Generic.List[IntPtr]'
  $ts = [Jan]::Titulos([uint32]$p, $hs)
  $r = @(); for ($i = 0; $i -lt $ts.Count; $i++) { $r += [pscustomobject]@{ Titulo = $ts[$i]; H = $hs[$i] } }
  return $r
}
function Tecla($s) { [System.Windows.Forms.SendKeys]::SendWait($s); Start-Sleep -Milliseconds 250 }

if (Test-Path $Marcador) { Remove-Item $Marcador -Force }
$antes = Janelas $Alvo
"janelas antes: " + (($antes | ForEach-Object { $_.Titulo }) -join " | ")

# 1) janela Scripting
$scripting = $antes | Where-Object { $_.Titulo -match 'Scripting' } | Select-Object -First 1
if (-not $scripting) {
  for ($n = 1; $n -le 10 -and -not $scripting; $n++) {
    [Microsoft.VisualBasic.Interaction]::AppActivate($Alvo); Start-Sleep -Milliseconds 400
    Tecla "%t"                                     # Alt+T: menu Tools
    for ($i = 0; $i -lt $n; $i++) { Tecla "{DOWN}" }
    Tecla "{ENTER}"; Start-Sleep -Milliseconds 900
    $agora = Janelas $Alvo
    $novas = $agora | Where-Object { $t = $_.Titulo; -not ($antes | Where-Object { $_.Titulo -eq $t }) }
    "tentativa $n -> novas: " + (($novas | ForEach-Object { $_.Titulo }) -join " | ")
    $scripting = $novas | Where-Object { $_.Titulo -match 'Scripting' } | Select-Object -First 1
    if (-not $scripting -and $novas) {
      # abriu outra coisa: fecha
      [Jan]::SetForegroundWindow($novas[0].H) | Out-Null; Start-Sleep -Milliseconds 300; Tecla "{ESC}"; Start-Sleep -Milliseconds 500
    } elseif (-not $scripting) {
      Tecla "{ESC}"   # fecha o menu que ficou aberto
    }
  }
}
if (-not $scripting) { "NÃO achei a janela Scripting"; exit 2 }
"janela Scripting: '$($scripting.Titulo)'"

# 2) File > Load script... e digitar o caminho
[Jan]::SetForegroundWindow($scripting.H) | Out-Null; Start-Sleep -Milliseconds 500
Tecla "%f"; Tecla "{ENTER}"; Start-Sleep -Milliseconds 1200   # 1º item: Load script...
$dlg = (Janelas $Alvo) | Where-Object { $_.Titulo -match 'script|Script|Abrir|Open|Load' -and $_.Titulo -notmatch '^Scripting$' } | Select-Object -First 1
"diálogo: '" + $(if ($dlg) { $dlg.Titulo } else { '?' }) + "'"
Tecla ($Script -replace '([+^%~(){}])', '{$1}')
Tecla "{ENTER}"
Start-Sleep -Seconds 3
if (Test-Path $Marcador) { "OK: script carregado (marcador existe)"; Get-Content $Marcador; exit 0 }
"marcador não apareceu; janelas agora: " + (((Janelas $Alvo) | ForEach-Object { $_.Titulo }) -join " | ")
exit 1
