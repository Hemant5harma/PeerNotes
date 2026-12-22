import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import React from 'react'
import { ChevronRight, Sparkles } from 'lucide-react'
import { aiActions, type AiAction } from '@peernotes/shared/ai'
import { shortcutLabel } from '../../commands'

export function AiWritingMenu({
  actions,
  language,
  onOpenChange,
  onAction
}: {
  actions: AiAction[] | null
  language: string
  onOpenChange: (open: boolean) => void
  onAction: (action: AiAction, language?: string) => void
}) {
  return (
    <DropdownMenu.Root open={actions !== null} onOpenChange={onOpenChange}>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          className="button-ghost toolbar-button"
          aria-label="AI writing"
          title={`AI writing (${shortcutLabel('aiWriting.open')})`}
        >
          <Sparkles size={16} aria-hidden="true" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="menu-content" align="end" sideOffset={6}>
          {actions?.map((action) =>
            action === 'translate' ? (
              <DropdownMenu.Sub key={action}>
                <DropdownMenu.SubTrigger className="menu-item">
                  Translate <ChevronRight size={14} aria-hidden="true" />
                </DropdownMenu.SubTrigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.SubContent className="menu-content" sideOffset={4}>
                    {[...new Set([language, 'English', 'French', 'Hindi', 'Spanish'].filter(Boolean))].map((value) => (
                      <DropdownMenu.Item
                        key={value}
                        className="menu-item"
                        onSelect={() => onAction('translate', value)}
                      >
                        {value}
                      </DropdownMenu.Item>
                    ))}
                    <DropdownMenu.Item className="menu-item" onSelect={() => onAction('translate')}>
                      Other language…
                    </DropdownMenu.Item>
                  </DropdownMenu.SubContent>
                </DropdownMenu.Portal>
              </DropdownMenu.Sub>
            ) : (
              <DropdownMenu.Item key={action} className="menu-item" onSelect={() => onAction(action)}>
                {aiActions[action].label}
              </DropdownMenu.Item>
            )
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
