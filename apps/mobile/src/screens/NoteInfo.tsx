import React, { useCallback, useState } from 'react'
import { StyleSheet, View } from 'react-native'

import { NoteInfoPanel } from '../components/noteinfo/NoteInfoPanel'
import { useNav, useBackHandler } from '../nav'
import { useTheme } from '../theme'

type Params = {
  spaceId?: string
  noteId?: string
}

export default function NoteInfo() {
  const nav = useNav()
  const theme = useTheme()
  const [params] = useState(() => (nav.current.params ?? {}) as Params)
  const spaceId = params.spaceId ?? ''
  const noteId = params.noteId ?? ''

  const close = useCallback(() => {
    nav.pop()
  }, [nav])

  const onBack = useCallback(() => {
    close()
    return true
  }, [close])
  useBackHandler(onBack)

  return (
    <View style={[styles.root, { backgroundColor: theme.colors.bg }]}>
      <NoteInfoPanel spaceId={spaceId} noteId={noteId} closeLabel="Back" onClose={close} onAfterDelete={close} />
    </View>
  )
}

const styles = StyleSheet.create({
  root: {
    flex: 1
  }
})
