-- EasyWorship 7 sitt eget skjema for main.db i en timeplan (.ewsx), ORDRETT slik
-- EasyWorship 7.4.1.3 lagrer det (lest ut av sqlite_master i ekte filer, okt. 2026).
-- Ikke rett på teksten: EasyWorship leser den igjen når fila åpnes. Linjeskiftene
-- er \n her og gjøres om til \r\n (det EW lagrer) i src/easyworship.js.
-- Hver setning slutter med «;» på slutten av en linje — det er det modulen deler på.
CREATE TABLE element (
"rowid"                 integer PRIMARY KEY NOT NULL UNIQUE,
slide_id                integer,
element_uid             text,
element_type            int8,
element_style_type      int8,
order_index             integer,
x                       double,
y                       double,
width                   double,
height                  double,
background_resource_id  integer,
foreground_resource_id  integer,
shape_resource_id       integer,
internal_mute           boolean,
from_master             boolean,
/* Foreign keys */
FOREIGN KEY (background_resource_id)
REFERENCES resource("rowid")
ON DELETE SET NULL
ON UPDATE CASCADE,
FOREIGN KEY (slide_id)
REFERENCES slide("rowid")
ON DELETE CASCADE
ON UPDATE CASCADE,
FOREIGN KEY (foreground_resource_id)
REFERENCES resource("rowid")
ON DELETE SET NULL
ON UPDATE CASCADE,
FOREIGN KEY (shape_resource_id)
REFERENCES resource("rowid")
ON DELETE SET NULL
ON UPDATE CASCADE
);
CREATE TABLE element_property (
"rowid"     integer PRIMARY KEY NOT NULL UNIQUE,
group_id    integer,
value_type  byte,
"key"       text,
value       text,
/* Foreign keys */
FOREIGN KEY (group_id)
REFERENCES element_property_group("rowid")
ON DELETE CASCADE
ON UPDATE CASCADE
);
CREATE TABLE element_property_group (
"rowid"     integer PRIMARY KEY NOT NULL UNIQUE,
link_id     integer,
group_name  text,
/* Foreign keys */
FOREIGN KEY (link_id)
REFERENCES element("rowid")
ON DELETE CASCADE
ON UPDATE CASCADE
);
CREATE TABLE file (
"rowid"    integer PRIMARY KEY NOT NULL UNIQUE,
file_hash  text,
filename   text
, shared_filename text);
CREATE TABLE info (
"rowid"      integer PRIMARY KEY NOT NULL UNIQUE,
version      text,
version_min  text
);
CREATE TABLE presentation (
"rowid"                  integer PRIMARY KEY AUTOINCREMENT NOT NULL UNIQUE,
presentation_uid         text,
presentation_rev_uid     text,
presentation_global_uid  text,
presentation_type        int8,
aspect_ratio             text,
group_level              integer,
order_index              integer,
thumbnail_slide_id       integer,
layout_revision          integer DEFAULT 1,
thumbnail_desired_rev    integer DEFAULT 1,
thumbnail_rev            integer DEFAULT 1,
thumbnail                jpeg,
auto_theme               boolean,
looping                  boolean,
title                    text COLLATE UTF8_U_CI,
author                   text COLLATE UTF8_U_CI,
copyright                text COLLATE UTF8_U_CI,
administrator            text COLLATE UTF8_U_CI,
description              text,
tags                     text COLLATE UTF8_U_CI,
reference_number         text COLLATE UTF8_U_CI,
provider_id              integer DEFAULT -1,
vendor_id                integer,
notes                    text,
modified_date            datetime,
ready                    integer DEFAULT 1,
error_no                 integer,
/* Foreign keys */
FOREIGN KEY (thumbnail_slide_id)
REFERENCES slide("rowid")
ON DELETE SET NULL
ON UPDATE CASCADE
);
CREATE TABLE presentation_property (
"rowid"     integer PRIMARY KEY NOT NULL UNIQUE,
group_id    integer,
value_type  byte,
"key"       text,
value       text,
/* Foreign keys */
FOREIGN KEY (group_id)
REFERENCES presentation_property_group("rowid")
ON DELETE CASCADE
ON UPDATE CASCADE
);
CREATE TABLE "presentation_property_global" (
"rowid"     integer PRIMARY KEY NOT NULL UNIQUE,
group_id    integer,
value_type  byte,
"key"       text,
value       text,
/* Foreign keys */
FOREIGN KEY (group_id)
REFERENCES "presentation_property_group_global"("rowid")
ON DELETE CASCADE
ON UPDATE CASCADE
);
CREATE TABLE "presentation_property_group" (
"rowid"     integer PRIMARY KEY NOT NULL UNIQUE,
link_id     integer,
group_name  text,
/* Foreign keys */
FOREIGN KEY (link_id)
REFERENCES presentation("rowid")
ON DELETE CASCADE
ON UPDATE CASCADE
);
CREATE TABLE "presentation_property_group_global" (
"rowid"     integer PRIMARY KEY NOT NULL UNIQUE,
link_id     integer,
group_name  text,
/* Foreign keys */
FOREIGN KEY (link_id)
REFERENCES presentation("rowid")
ON DELETE CASCADE
ON UPDATE CASCADE
);
CREATE TABLE resource (
"rowid"        integer PRIMARY KEY NOT NULL UNIQUE,
resource_hash  integer,
resource_uid   text,
resource_type  int8,
title          text COLLATE UTF8_U_CI,
author         text COLLATE UTF8_U_CI,
copyright      text COLLATE UTF8_U_CI,
description    text,
tags           text COLLATE UTF8_U_CI
);
CREATE TABLE resource_audio (
"rowid"            integer PRIMARY KEY NOT NULL UNIQUE,
resource_id        integer,
file_id            integer,
original_filename  text,
filesize           int64,
modified_date      datetime,
start_pos          int64 DEFAULT -1,
end_pos            int64 DEFAULT -1,
duration           int64,
repeating          boolean, video_stream_count integer, audio_stream_count integer, video_stream_type integer DEFAULT -1, audio_stream_type integer DEFAULT -1, audio_stream_profile integer DEFAULT -1,
/* Foreign keys */
FOREIGN KEY (file_id)
REFERENCES file("rowid")
ON DELETE SET NULL
ON UPDATE CASCADE,
FOREIGN KEY (resource_id)
REFERENCES resource("rowid")
ON DELETE CASCADE
ON UPDATE CASCADE
);
CREATE TABLE resource_color (
"rowid"      integer PRIMARY KEY NOT NULL UNIQUE,
resource_id  integer,
color        integer,
/* Foreign keys */
FOREIGN KEY (resource_id)
REFERENCES resource("rowid")
ON DELETE CASCADE
ON UPDATE CASCADE
);
CREATE TABLE resource_dvd (
"rowid"                 integer PRIMARY KEY NOT NULL UNIQUE,
resource_id             integer,
resource_dvd_disk_id    integer,
modified_date           datetime,
start_pos               int64 DEFAULT -1,
end_pos                 int64 DEFAULT -1,
poster_frame_pos        int64 DEFAULT -1,
width                   integer,
height                  integer,
duration                int64,
repeating               boolean,
clip_title              integer,
clip_chapter            integer,
clip_angle              integer,
clip_audio              integer,
clip_subpicture         integer,
clip_segment_start_pos  int64,
clip_segment_duration   int64,
clip_fps_flag           integer,
thumbnail               jpeg,
/* Foreign keys */
FOREIGN KEY (resource_dvd_disk_id)
REFERENCES resource_dvd_disk("rowid")
ON DELETE CASCADE
ON UPDATE CASCADE,
FOREIGN KEY (resource_id)
REFERENCES resource("rowid")
ON DELETE CASCADE
ON UPDATE CASCADE
);
CREATE TABLE resource_dvd_disk (
"rowid"    integer PRIMARY KEY NOT NULL UNIQUE,
disk_uid   text,
disk_name  text COLLATE UTF8_U_CI
);
CREATE TABLE resource_dvd_pc (
"rowid"           integer PRIMARY KEY NOT NULL UNIQUE,
resource_id       integer,
segment_bookmark  blob,
clip_bookmark     blob,
bookmark_os_ver   integer,
/* Foreign keys */
FOREIGN KEY (resource_id)
REFERENCES resource("rowid")
ON DELETE CASCADE
ON UPDATE CASCADE
);
CREATE TABLE resource_feed (
"rowid"        integer PRIMARY KEY NOT NULL UNIQUE,
resource_id    integer,
feed_type      int8,
modified_date  datetime,
thumbnail      png,
/* Foreign keys */
FOREIGN KEY (resource_id)
REFERENCES resource("rowid")
ON DELETE CASCADE
ON UPDATE CASCADE
);
CREATE TABLE resource_feed_pc (
"rowid"            integer PRIMARY KEY NOT NULL UNIQUE,
resource_id        integer,
device_name        text COLLATE UTF8_U_CI,
device_uid         text,
video_standard     integer,
color_compression  text,
frame_rate         integer,
input_port         integer,
width              integer,
height             integer,
field_dominance    integer,
/* Foreign keys */
FOREIGN KEY (resource_id)
REFERENCES resource("rowid")
ON DELETE CASCADE
ON UPDATE CASCADE
);
CREATE TABLE resource_gradient (
"rowid"      integer PRIMARY KEY NOT NULL UNIQUE,
resource_id  integer,
angle        integer, transparent boolean,
/* Foreign keys */
FOREIGN KEY (resource_id)
REFERENCES resource("rowid")
ON DELETE CASCADE
ON UPDATE CASCADE
);
CREATE TABLE resource_gradient_color (
"rowid"       integer PRIMARY KEY NOT NULL UNIQUE,
resource_id   integer,
color_from    integer,
color_to      integer,
percent_from  double,
percent_to    double,
ramp          int8,
/* Foreign keys */
FOREIGN KEY (resource_id)
REFERENCES resource("rowid")
ON DELETE CASCADE
ON UPDATE CASCADE
);
CREATE TABLE resource_image (
"rowid"            integer PRIMARY KEY NOT NULL UNIQUE,
resource_id        integer,
file_id            integer,
original_filename  text,
filesize           int64,
modified_date      datetime,
width              integer,
height             integer,
/* Foreign keys */
FOREIGN KEY (file_id)
REFERENCES file("rowid")
ON DELETE SET NULL
ON UPDATE CASCADE,
FOREIGN KEY (resource_id)
REFERENCES resource("rowid")
ON DELETE CASCADE
ON UPDATE CASCADE
);
CREATE TABLE resource_powerpoint (
"rowid"            integer PRIMARY KEY NOT NULL UNIQUE,
resource_id        integer,
file_id            integer,
original_filename  text,
filesize           int64,
modified_date      datetime,
width              integer,
height             integer,
/* Foreign keys */
FOREIGN KEY (resource_id)
REFERENCES resource("rowid")
ON DELETE CASCADE
ON UPDATE CASCADE,
FOREIGN KEY (file_id)
REFERENCES file("rowid")
ON DELETE SET NULL
ON UPDATE CASCADE
);
CREATE TABLE resource_shape (
"rowid"      integer PRIMARY KEY NOT NULL UNIQUE,
resource_id  integer,
shape_data   text,
/* Foreign keys */
FOREIGN KEY (resource_id)
REFERENCES resource("rowid")
ON DELETE CASCADE
ON UPDATE CASCADE
);
CREATE TABLE resource_text (
"rowid"      integer PRIMARY KEY NOT NULL UNIQUE,
resource_id  integer,
rtf          rtf,
/* Foreign keys */
FOREIGN KEY (resource_id)
REFERENCES resource("rowid")
ON DELETE CASCADE
ON UPDATE CASCADE
);
CREATE TABLE resource_video (
"rowid"            integer PRIMARY KEY NOT NULL UNIQUE,
resource_id        integer,
file_id            integer,
original_filename  text,
filesize           int64,
modified_date      datetime,
start_pos          int64 DEFAULT -1,
end_pos            int64 DEFAULT -1,
poster_frame_pos   int64 DEFAULT -1,
width              integer,
height             integer,
duration           int64,
repeating          boolean, alpha_channel_mode int8, video_stream_count integer, audio_stream_count integer, video_stream_type integer DEFAULT -1, audio_stream_type integer DEFAULT -1, audio_stream_profile integer DEFAULT -1,
/* Foreign keys */
FOREIGN KEY (resource_id)
REFERENCES resource("rowid")
ON DELETE CASCADE
ON UPDATE CASCADE,
FOREIGN KEY (file_id)
REFERENCES file("rowid")
ON DELETE SET NULL
ON UPDATE CASCADE
);
CREATE TABLE resource_web (
"rowid"             integer PRIMARY KEY NOT NULL UNIQUE,
resource_id         integer,
url                 text COLLATE UTF8_U_CI,
remove_scroll_bars  boolean,
/* Foreign keys */
FOREIGN KEY (resource_id)
REFERENCES resource("rowid")
ON DELETE CASCADE
ON UPDATE CASCADE
);
CREATE TABLE slide (
"rowid"                         integer PRIMARY KEY AUTOINCREMENT NOT NULL UNIQUE,
presentation_id                 integer NOT NULL,
title                           text,
slide_uid                       text,
slide_rev_uid                   text,
order_index                     integer,
layout_flag                     integer,
theme_id                        integer,
theme_slide_uid                 text,
modified_theme_id               integer,
modified_theme_layout_revision  integer,
layout_revision                 integer DEFAULT 1,
thumbnail_desired_rev           integer DEFAULT 1,
thumbnail_rev                   integer DEFAULT 1,
thumbnail                       jpeg,
/* Foreign keys */
FOREIGN KEY (presentation_id)
REFERENCES presentation("rowid")
ON DELETE CASCADE
ON UPDATE CASCADE
);
CREATE TABLE "slide_property" (
"rowid"     integer PRIMARY KEY NOT NULL UNIQUE,
group_id    integer,
value_type  byte,
"key"       text,
value       text,
/* Foreign keys */
FOREIGN KEY (group_id)
REFERENCES "slide_property_group"("rowid")
ON DELETE CASCADE
ON UPDATE CASCADE
);
CREATE TABLE slide_property_group (
"rowid"     integer PRIMARY KEY NOT NULL UNIQUE,
link_id     integer,
group_name  text,
/* Foreign keys */
FOREIGN KEY (link_id)
REFERENCES slide("rowid")
ON DELETE CASCADE
ON UPDATE CASCADE
);
CREATE TABLE token (
"rowid"                 integer PRIMARY KEY NOT NULL UNIQUE,
presentation_id         integer,
uid                     text,
token_name              text COLLATE UTF8_U_CI,
token_type              int8,
token_format            text,
token_interval          int8,
token_time_value        datetime,
token_time_value_fixed  datetime,
token_allow_overrun     boolean,
token_value             text,
/* Foreign keys */
FOREIGN KEY (presentation_id)
REFERENCES presentation("rowid")
ON DELETE CASCADE
ON UPDATE CASCADE
);
CREATE INDEX element_Index01
ON element
(slide_id, order_index);
CREATE INDEX element_property_Index01
ON element_property
(group_id);
CREATE INDEX element_property_group_Index01
ON element_property_group
(link_id, group_name);
CREATE INDEX file_Index01
ON file
(file_hash);
CREATE INDEX idx_presentations_group_level_order_index
ON presentation
(group_level, order_index);
CREATE INDEX presentation_Index01
ON presentation
(presentation_uid, presentation_rev_uid);
CREATE INDEX presentation_Index02
ON presentation
(provider_id);
CREATE INDEX presentation_property_Index01
ON presentation_property
(group_id);
CREATE INDEX presentation_property_global_Index01
ON presentation_property_global
(group_id);
CREATE INDEX presentation_property_group_Index01
ON presentation_property_group
(link_id, group_name);
CREATE INDEX presentation_property_group_global_Index01
ON presentation_property_group_global
(link_id, group_name);
CREATE INDEX resource_Index01
ON resource
(resource_hash);
CREATE INDEX resource_Index02
ON resource
(resource_uid);
CREATE INDEX resource_audio_Index01
ON resource_audio
(resource_id);
CREATE INDEX resource_audio_Index02
ON resource_audio
(file_id);
CREATE INDEX resource_color_Index01
ON resource_color
(resource_id);
CREATE INDEX resource_dvd_Index01
ON resource_dvd
(resource_id);
CREATE INDEX resource_dvd_pc_Index01
ON resource_dvd_pc
(resource_id);
CREATE INDEX resource_feed_Index01
ON resource_feed
(resource_id);
CREATE INDEX resource_feed_pc_Index01
ON resource_feed_pc
(resource_id);
CREATE INDEX resource_gradient_Index01
ON resource_gradient
(resource_id);
CREATE INDEX resource_gradient_color_Index01
ON resource_gradient_color
(resource_id);
CREATE INDEX resource_image_Index01
ON resource_image
(resource_id);
CREATE INDEX resource_image_Index02
ON resource_image
(file_id);
CREATE INDEX resource_powerpoint_Index01
ON resource_powerpoint
(resource_id);
CREATE INDEX resource_powerpoint_Index02
ON resource_powerpoint
(file_id);
CREATE INDEX resource_shape_Index01
ON resource_shape
(resource_id);
CREATE INDEX resource_text_Index01
ON resource_text
(resource_id);
CREATE INDEX resource_video_Index01
ON resource_video
(resource_id);
CREATE INDEX resource_video_Index02
ON resource_video
(file_id);
CREATE INDEX resource_web_Index01
ON resource_web
(resource_id);
CREATE INDEX idx_slides_presentation_id_order_index
ON slide
(presentation_id, order_index);
CREATE INDEX slide_property_Index01
ON slide_property
(group_id);
CREATE INDEX slide_property_group_Index01
ON slide_property_group
(link_id, group_name);
