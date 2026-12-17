-- Removes protected indicators only. Original scripts in psp_private_pine_scripts are never touched.
begin;
drop function if exists public.psp_protected_indicators_v1(),public.psp_protected_indicator_source_v1(uuid,integer,text),public.psp_protected_indicator_publish_v1(uuid,text),public.psp_protected_indicator_access_v1(uuid,text,timestamptz,boolean),public.psp_protected_indicator_enable_v1(uuid,boolean);
drop function if exists psp_chart_security.protected_indicator_list(),psp_chart_security.protected_indicator_source(uuid,integer,text),psp_chart_security.protected_indicator_publish(uuid,text),psp_chart_security.protected_indicator_access(uuid,text,timestamptz,boolean),psp_chart_security.protected_indicator_enable(uuid,boolean),psp_chart_security.can_use_protected_indicator(uuid);
drop table if exists psp_chart_security.protected_indicator_grants,psp_chart_security.protected_indicators,psp_chart_security.protected_indicator_server;
commit;
