import React from 'react'

export interface EmptyStateAction {
  label: string
  onClick: () => void
  icon?: React.ReactNode
}

export function EmptyState(props: {
  icon?: React.ReactNode
  title?: string
  message?: React.ReactNode
  action?: EmptyStateAction
}): React.JSX.Element {
  const { icon, title, message, action } = props
  return (
    <div className="empty-state">
      {icon ? (
        <div className="empty-state-icon" aria-hidden="true">
          {icon}
        </div>
      ) : null}
      {title ? <div className="empty-state-title">{title}</div> : null}
      {message ? <div className="empty-state-message">{message}</div> : null}
      {action ? (
        <button className="button-primary empty-state-action" onClick={action.onClick}>
          {action.icon}
          {action.label}
        </button>
      ) : null}
    </div>
  )
}
