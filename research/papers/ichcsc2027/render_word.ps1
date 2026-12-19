param([string]$DocumentPath, [string]$PdfPath)
$ErrorActionPreference = 'Stop'
$wordApplication = New-Object -ComObject Word.Application
$wordApplication.Visible = $false
$wordApplication.DisplayAlerts = 0
$wordApplication.AutomationSecurity = 3
$openedDocument = $null
try {
    $openedDocument = $wordApplication.Documents.Open($DocumentPath, $false, $true)
    $openedDocument.Repaginate()
    $openedDocument.ExportAsFixedFormat($PdfPath, 17)
    Write-Output ("Pages " + $openedDocument.ComputeStatistics(2))
} finally {
    if ($null -ne $openedDocument) { $openedDocument.Close(0) }
    $wordApplication.Quit()
    [System.Runtime.InteropServices.Marshal]::ReleaseComObject($wordApplication) | Out-Null
}
