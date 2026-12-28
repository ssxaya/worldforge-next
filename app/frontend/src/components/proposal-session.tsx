import { createContext, useContext, useMemo, useCallback, useState, type ReactNode } from 'react';
import type { CreationStructure } from '../../../contracts/creation-chat.ts';

type Form = { blueprint:string; structure:CreationStructure };
type Editor = { open(key?:string):void; version:string; original:Form };
const ProposalContext = createContext<{
  forms:Map<string,Form>;
  editors:Map<string,Editor>;
  register(id:string,editor?:Editor):void;
  update(id:string, form:Form):void;
} | null>(null);
export const useProposalSession = () => useContext(ProposalContext);
export function ProposalSession({ children }: { children:ReactNode }) {
  const [forms, setForms] = useState(new Map<string,Form>());
  const [editors,setEditors] = useState(new Map<string,Editor>());
  const register = useCallback((id:string,editor?:Editor) => setEditors(old => {
    const next = new Map(old);
    if (editor) next.set(id,editor); else next.delete(id);
    return next;
  }), []);
  const value = useMemo(() => ({
    forms, editors, register,
    update(id:string, form:Form) { setForms(previous => new Map(previous).set(id,form)); },
  }),[forms,editors]);
  return <ProposalContext.Provider value={value}>{children}</ProposalContext.Provider>;
}
