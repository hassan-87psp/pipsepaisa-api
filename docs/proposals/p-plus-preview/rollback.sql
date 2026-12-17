begin;
-- Keep timing records so a re-enable cannot reset past trials.
update psp_chart_security.preview_products set enabled=false where enabled;
commit;
