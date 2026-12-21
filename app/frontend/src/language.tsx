import {createContext,useContext,useLayoutEffect,useMemo,useState,type ReactNode} from 'react';
import {formatters,loadLocale,localeKey,type Locale} from './i18n.ts';

const Language=createContext({locale:'zh-CN' as Locale,...formatters('zh-CN'),failed:false,change:(_value:Locale)=>{}});
export function LanguageProvider({children}:{children:ReactNode}){
  const [locale,setLocale]=useState<Locale>(()=>loadLocale());
  const [failed,setFailed]=useState(false);
  useLayoutEffect(()=>{document.documentElement.lang=locale;},[locale]);
  const value=useMemo(()=>({locale,...formatters(locale),failed,change(next:Locale){
    try{window.localStorage.setItem(localeKey,next);setLocale(next);setFailed(false);}
    catch{setLocale('zh-CN');setFailed(true);}
  }}),[locale,failed]);
  return <Language.Provider value={value}>{children}</Language.Provider>;
}
export const useLanguage=()=>useContext(Language);
