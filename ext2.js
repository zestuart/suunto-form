function(conn) {
  // id 0 = 00012004 Activity State. UUIDs are little-endian byte arrays (reversed
  // from canonical 00010003- / 00012004-8589-4d81-9803-a7a8ab3b0c06).
  appConn.regUuid(conn, 0,
    [6, 12, 59, 171, 168, 167, 3, 152, 129, 77, 137, 133, 3, 0, 1, 0],
    [6, 12, 59, 171, 168, 167, 3, 152, 129, 77, 137, 133, 4, 32, 1, 0]);
}
