import * as React from "react"
import { cn } from "cn"
import { ChevronDownIcon } from "lucide-react"

// Native <select> behind the same look as the other inputs. Radix Select is deliberately not used:
// it injects <style> elements at runtime (popper viewport, scroll lock), which the strict
// `style-src 'self'` policy blocks. The option list itself is drawn by the browser.
export type SelectOption = { value: string; label: React.ReactNode }

function Select({
  value,
  onValueChange,
  options,
  className,
  size = "default",
  ...props
}: Omit<React.SelectHTMLAttributes<HTMLSelectElement>, "value" | "onChange" | "size"> & {
  value: string
  onValueChange: (value: string) => void
  options: SelectOption[]
  size?: "sm" | "default"
}) {
  return (
    <span data-slot="select" className="relative inline-flex w-fit max-w-full items-center">
      <select
        data-slot="select-native"
        data-size={size}
        className={cn(
          "w-full min-w-0 appearance-none rounded-lg border border-input bg-transparent py-2 pr-8 pl-2.5 text-sm whitespace-nowrap transition-colors select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive dark:bg-input/30 data-[size=default]:h-8 data-[size=sm]:h-7 data-[size=sm]:rounded-[min(var(--radius-md),10px)] data-[size=sm]:text-xs",
          className
        )}
        value={value}
        onChange={event => onValueChange(event.target.value)}
        {...props}
      >
        {options.map(option => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </select>
      <ChevronDownIcon className="pointer-events-none absolute right-2.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
    </span>
  )
}

export { Select }
