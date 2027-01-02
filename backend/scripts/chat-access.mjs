/** What the chat service may call. Its role reads and writes no table. */
export const chatGrants = (role) => `GRANT EXECUTE ON FUNCTION
  list_chat_threads(uuid,text,uuid),list_chat_members(uuid,text,text),
  create_chat_thread(uuid,text,uuid,text,uuid[]),read_chat_thread(uuid,text,uuid,integer),
  send_chat_message(uuid,text,uuid,uuid,text),mark_chat_read(uuid,text,uuid,integer),
  leave_chat_group(uuid,text,uuid),chat_event_revision(uuid,text),set_chat_reaction(uuid,text,uuid,integer,text,boolean),
  search_chat_mentions(uuid,text,uuid,text),send_chat_message_with_mentions(uuid,text,uuid,uuid,text,uuid[]),
  create_chat_channel(uuid,text,uuid,text,uuid[]),list_chat_with_channels(uuid,text,uuid),
  read_chat_with_channel(uuid,text,uuid,integer),read_chat_channel_roster(uuid,text,uuid),
  change_chat_channel_roster(uuid,text,uuid,uuid,boolean,integer),
  moderate_chat_channel_message(uuid,text,uuid,integer),
  read_chat_with_files(uuid,text,uuid,integer),chat_file_option(uuid,text,uuid,text),
  read_chat_with_contact(uuid,text,uuid,integer),change_chat_contact_block(uuid,text,uuid,boolean,integer),
  read_chat_direct_presence(uuid,text,uuid),change_chat_direct_presence(uuid,text,uuid,uuid,text),prune_chat_direct_presence(),
  send_chat_message_with_files(uuid,text,uuid,uuid,text,uuid[],uuid[]),
  send_chat_message_with_reply(uuid,text,uuid,uuid,text,uuid[],uuid[],text[],uuid[],integer),
  edit_chat_message(uuid,text,uuid,integer,text),withdraw_chat_message(uuid,text,uuid,integer),
  set_chat_pin(uuid,text,uuid,integer,boolean),read_chat_with_details(uuid,text,uuid,integer),
  list_chat_with_mentions(uuid,text,uuid),search_chat_thread(uuid,text,uuid,text),
  list_chat_with_previews(uuid,text,uuid),search_chat_links(uuid,text,uuid,text),read_chat_with_links(uuid,text,uuid,integer),read_chat_with_people(uuid,text,uuid,integer),read_chat_resources(uuid,text,uuid),
  send_chat_message_with_links(uuid,text,uuid,uuid,text,uuid[],uuid[],text[],uuid[]),
  set_chat_message_link(uuid,text,uuid,integer,text,uuid,boolean)
  TO ${role}`;
