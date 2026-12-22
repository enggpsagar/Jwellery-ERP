"use client"

import { createContext, useContext, useEffect } from "react"

import { pruneExpiredFormDrafts } from "@/lib/offline/form-drafts"

/**
 * "user:store" — which kept drafts belong to whoever is signed in, in the
 * store they're working in, so a draft never shows up for another user on a
 * shared counter PC, or in another store. Set by app/(dashboard)/layout.tsx.
 * Null (no provider, or no store yet) turns autosave off.
 */
const FormDraftScopeContext = createContext<string | null>(null)

export function FormDraftScopeProvider({
  userId,
  storeId,
  children,
}: {
  userId: string
  storeId: string | null
  children: React.ReactNode
}) {
  useEffect(() => {
    pruneExpiredFormDrafts()
  }, [])

  return (
    <FormDraftScopeContext.Provider value={storeId ? `${userId}:${storeId}` : null}>
      {children}
    </FormDraftScopeContext.Provider>
  )
}

export function useFormDraftScope() {
  return useContext(FormDraftScopeContext)
}
