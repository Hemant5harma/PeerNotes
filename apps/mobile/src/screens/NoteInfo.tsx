import React, { useCallback, useState } from 'react'
import { View } from 'react-native'

import { NoteSheet } from '../components/NoteSheet'
import { useNav } from '../nav'
import { useTheme } from '../theme'

type Params = {
  spaceId?: string
  noteId?: string
}

export default function NoteInfo() {
  const nav = useNav()
  const theme = useTheme()
  const [params] = useState(() => (nav.current.params ?? {}) as Params)

  const close = useCallback(() => {
    nav.pop()
  }, [nav])

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.paper2 }}>
      <NoteSheet
        open
        spaceId={params.spaceId ?? ''}
        noteId={params.noteId ?? ''}
        openMode="replace"
        onClose={close}
        onAfterDelete={close}
      />
    </View>
  )
}
