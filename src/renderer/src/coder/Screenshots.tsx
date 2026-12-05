import { Images } from 'lucide-react'
import type { ScreenshotDisplay } from '@/lib/store/settings'

export function Screenshots({
  screenshots,
  total,
  display
}: {
  screenshots: string[]
  /** Every screenshot sent to the AI, which can exceed the thumbnails kept around */
  total: number
  display: ScreenshotDisplay
}) {
  if (display === 'none') return null

  if (display === 'count') {
    // Themed so the card reads correctly on both the dark and the light surface
    return (
      <div className="mb-4 inline-flex items-center gap-1.5 rounded-lg border border-app-chip-border bg-app-chip px-2.5 py-1 text-sm text-app-chip-fg select-none">
        <Images className="h-4 w-4" />
        {total} 张截图
      </div>
    )
  }

  const firstNumber = total - screenshots.length + 1
  return (
    <div className="mb-4">
      {firstNumber > 1 && (
        <p className="mb-1.5 text-xs text-app-panel-fg">
          共 {total} 张，显示最近 {screenshots.length} 张
        </p>
      )}
      <ul aria-label="截图缩略图" className="flex items-start gap-2 overflow-x-auto pb-2">
        {screenshots.map((data, index) => {
          const number = firstNumber + index
          const label = `第 ${number} 张截图`
          return (
            <li key={number} className="w-40 max-w-full shrink-0">
              <img
                src={`data:image/png;base64,${data}`}
                alt={label}
                className="aspect-video w-full rounded-lg border border-app-border bg-app-chip object-contain shadow-lg transition-shadow hover:shadow-xl"
              />
              <span
                aria-hidden="true"
                className="mt-1 block text-xs tabular-nums text-app-panel-fg"
              >
                {label}
              </span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
