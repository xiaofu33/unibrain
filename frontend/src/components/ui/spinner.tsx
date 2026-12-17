import * as React from "react"
import { Loading03Icon } from "@hugeicons/core-free-icons"
import { cn } from "cn"
import { AppIcon } from "@/components/ui/app-icon"

function Spinner({
  className,
  ...props
}: Omit<React.ComponentProps<typeof AppIcon>, "icon">) {
  return (
    <AppIcon
      icon={Loading03Icon}
      data-slot="spinner"
      role="status"
      aria-label="Loading"
      className={cn("size-4 animate-spin", className)}
      {...props}
    />
  )
}

export { Spinner }
