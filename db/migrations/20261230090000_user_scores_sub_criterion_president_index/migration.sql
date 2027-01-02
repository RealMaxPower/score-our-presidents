-- Community medians and the outlier job read every score of one
-- (sub-criterion, president) pair; a sub-criterion page reads every score of
-- one sub-criterion. The existing indexes start with user_id or president_id.
CREATE INDEX "user_scores_sub_criterion_id_president_id_idx" ON "user_scores"("sub_criterion_id", "president_id");
