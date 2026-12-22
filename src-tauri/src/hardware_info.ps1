[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$os = Get-CimInstance Win32_OperatingSystem
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$gpu = @(Get-CimInstance Win32_VideoController | ForEach-Object { $_.Name })
$memory = @()
$tool = Join-Path $env:SystemRoot 'System32\nvidia-smi.exe'
if (Test-Path -LiteralPath $tool) {
  $memory = @(& $tool '--query-gpu=name,memory.used,memory.total,utilization.gpu' '--format=csv,noheader,nounits' 2>$null | ForEach-Object {
    if ($_ -match '^(.+),\s*(\d+),\s*(\d+),\s*(\d+)$') {
      @{name=$Matches[1]; used=[int]$Matches[2]; total=[int]$Matches[3]; load=[int]$Matches[4]}
    }
  })
}
@{cpu=$cpu.Name; cpuLoad=$cpu.LoadPercentage; ram=[math]::Round($os.TotalVisibleMemorySize/1MB,1); free=[math]::Round($os.FreePhysicalMemory/1MB,1); gpus=$gpu; memory=$memory} | ConvertTo-Json -Compress -Depth 4
