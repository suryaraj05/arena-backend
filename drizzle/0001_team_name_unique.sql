CREATE UNIQUE INDEX teams_game_name_lower_uidx ON teams (game_id, lower(name));
