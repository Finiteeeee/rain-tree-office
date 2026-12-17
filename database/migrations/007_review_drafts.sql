CREATE TABLE rain_tree.review_drafts (
 report_id uuid NOT NULL REFERENCES rain_tree.dedup_reports(id),
 group_id text NOT NULL, detail_enc text NOT NULL, version integer NOT NULL,
 updated_by uuid NOT NULL REFERENCES rain_tree.users(id), updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(report_id,group_id)
);
REVOKE ALL ON rain_tree.review_drafts FROM PUBLIC;
CREATE FUNCTION rain_tree.review_draft(payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,rain_tree AS $body$
DECLARE actor uuid;team uuid:=(payload->>'teamId')::uuid;r record;d record;
BEGIN
 SELECT user_id INTO actor FROM rain_tree.sessions WHERE token_hash=payload->>'tokenHash' AND revoked_at IS NULL AND expires_at>now() FOR SHARE;
 IF actor IS NULL THEN RETURN jsonb_build_object('error','SESSION_EXPIRED');END IF;
 PERFORM 1 FROM rain_tree.teams WHERE id=team FOR SHARE;
 PERFORM 1 FROM rain_tree.memberships WHERE team_id=team AND user_id=actor AND status='active' FOR SHARE;
 IF NOT FOUND THEN RETURN jsonb_build_object('error','TEAM_ACCESS_DENIED');END IF;
 SELECT x.* INTO r FROM rain_tree.dedup_reports x JOIN rain_tree.dedup_active a ON a.report_id=x.id JOIN rain_tree.upload_tasks t ON t.id=x.task_id
 WHERE x.id=(payload->>'reportId')::uuid AND x.task_id=(payload->>'taskId')::uuid AND x.team_id=team AND x.status='ready' AND x.source_version=t.version FOR UPDATE OF x FOR SHARE OF t;
 IF NOT FOUND THEN RETURN jsonb_build_object('error','VERSION_CONFLICT');END IF;
 SELECT * INTO d FROM rain_tree.review_drafts WHERE report_id=r.id AND group_id=payload->>'groupId';
 IF payload->>'mode'='get' THEN RETURN jsonb_build_object('version',COALESCE(d.version,0),'detailEnc',d.detail_enc);END IF;
 IF payload->>'mode'<>'put' OR COALESCE((payload->>'expectedVersion')::integer,-1)<>COALESCE(d.version,0) THEN RETURN jsonb_build_object('error','VERSION_CONFLICT');END IF;
 INSERT INTO rain_tree.review_drafts(report_id,group_id,detail_enc,version,updated_by) VALUES(r.id,payload->>'groupId',payload->>'detailEnc',1,actor)
 ON CONFLICT(report_id,group_id) DO UPDATE SET detail_enc=EXCLUDED.detail_enc,version=rain_tree.review_drafts.version+1,updated_by=actor,updated_at=now();
 INSERT INTO rain_tree.audit_events(id,team_id,actor_id,action,target_id,detail_enc,request_id)
 VALUES((payload->>'auditId')::uuid,team,actor,'upload:review-draft',r.task_id,payload->>'auditEnc',(payload->>'requestId')::uuid);
 RETURN jsonb_build_object('status','deferred','version',COALESCE(d.version,0)+1);
END $body$;
REVOKE ALL ON FUNCTION rain_tree.review_draft(jsonb) FROM PUBLIC;

CREATE FUNCTION rain_tree.manual_archive_reviewed(payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,rain_tree AS $body$
DECLARE current_version integer;
BEGIN
 PERFORM 1 FROM rain_tree.dedup_reports WHERE id=(payload->>'reportId')::uuid FOR UPDATE;
 SELECT version INTO current_version FROM rain_tree.review_drafts WHERE report_id=(payload->>'reportId')::uuid AND group_id=payload->>'groupId';
 IF COALESCE(current_version,0)<>COALESCE((payload->>'reviewVersion')::integer,-1) THEN RETURN jsonb_build_object('error','VERSION_CONFLICT');END IF;
 RETURN rain_tree.manual_archive(payload);
END $body$;
REVOKE ALL ON FUNCTION rain_tree.manual_archive_reviewed(jsonb) FROM PUBLIC;
